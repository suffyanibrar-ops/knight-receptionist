/**
 * Needs-Attention aggregator — one server-side query set that collects
 * everything in the clinic requiring a human decision:
 *
 *  1. missed-call callbacks        (missed inbound calls without an open callback task)
 *  2. unconfirmed appointments     (pending/requested, starting within 7 days)
 *  3. failed bookings & syncs      (external sync log failures)
 *  4. AI escalations               (open ai_escalation tasks)
 *  5. overdue follow-ups           (open/in_progress tasks past due)
 *  6. failed patient notifications (messages that failed after retries)
 *  7. cancelled appointments awaiting recovery (slot still in the future)
 *  8. integration failures         (external integrations failing their last test)
 *
 * Location scoping: appointment- and task-based categories are filtered to the
 * caller's allowed locations server-side (fail-closed). Call- and message-based
 * categories are clinic-level records (calls/messages carry no location tag in
 * this schema) and use the same clinic-wide visibility as the Calls/Messages
 * pages — restricted users see exactly what those pages already show them.
 *
 * Every row links to the underlying record; the workspace never fakes
 * "completion" — resolution happens in the linked module or via follow-up tasks.
 */

import { dbAdmin } from "@/db/client";
import { errors } from "@/lib/errors";

export interface AttentionItem {
  id: string;
  kind: string;
  title: string;
  detail: string;
  href: string;
  /** ISO timestamp used for sorting/labeling (event or due time). */
  at: string | null;
  overdue: boolean;
  priority: "high" | "normal";
  /** Offer a one-click "create follow-up task" action for this item. */
  canCreateTask: boolean;
  taskSeed: {
    title: string;
    category: string;
    priority: "low" | "normal" | "high" | "urgent";
    patientId?: string | null;
    appointmentId?: string | null;
    locationId?: string | null;
    callLogId?: string | null;
    dueAt?: string | null;
  } | null;
}

export interface AttentionCategory {
  key: string;
  label: string;
  description: string;
  count: number;
  items: AttentionItem[];
}

export interface AttentionFeed {
  total: number;
  categories: AttentionCategory[];
}

const oneOf = (v: unknown) => (Array.isArray(v) ? (v[0] ?? null) : v) as Record<string, unknown> | null;

function nameOf(p: unknown): string {
  const person = oneOf(p) as { first_name?: string; last_name?: string } | null;
  return person ? `${person.first_name ?? ""} ${person.last_name ?? ""}`.trim() : "";
}

/** Location clause helper: "all" → no filter; ids → IN list (fail-closed). */
function locationIn(column: string, allowed: string[] | "all"): { clause: string | null; values: string[] } {
  if (allowed === "all") return { clause: null, values: [] };
  if (allowed.length === 0) return { clause: "1=0", values: [] };
  return { clause: `${column} IN (${allowed.map(() => "?").join(",")})`, values: allowed };
}

export async function getAttentionFeed(input: {
  clinicId: string;
  allowedLocationIds: string[] | "all";
  timezone: string;
}): Promise<AttentionFeed> {
  if (!input.clinicId) throw errors.validation("clinic required");
  const db = dbAdmin();
  const now = new Date();
  const nowIso = now.toISOString();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
  const inSevenDays = new Date(now.getTime() + 7 * 86400000).toISOString();

  const apptLoc = locationIn("location_id", input.allowedLocationIds);
  const taskLoc = locationIn("location_id", input.allowedLocationIds);

  const [
    missedCallsRes,
    openCallbackTasksRes,
    unconfirmedRes,
    syncFailuresRes,
    aiEscalationsRes,
    overdueTasksRes,
    failedMessagesRes,
    cancelledRes,
    failingIntegrationsRes,
  ] = await Promise.all([
    // 1. Missed inbound calls (7d) — we subtract ones with an open callback task below.
    db
      .from("call_logs")
      .select(`id, from_number, status, started_at, outcome, patient_id,
               patient:patients(id, first_name, last_name)`)
      .eq("clinic_id", input.clinicId)
      .in("status", ["no_answer", "voicemail", "failed"])
      .eq("direction", "inbound")
      .gte("started_at", sevenDaysAgo)
      .order("started_at", { ascending: false })
      .limit(50),
    db
      .from("followup_tasks")
      .select("call_log_id, notes, status")
      .eq("clinic_id", input.clinicId)
      .eq("category", "callback")
      .in("status", ["open", "in_progress"]),
    // 2. Unconfirmed appointments starting within 7 days.
    db
      .from("appointments")
      .select(`id, starts_at, status, source, location_id,
               patient:patients(id, first_name, last_name, phone),
               appointment_type:appointment_types(name),
               location:locations(name)`)
      .eq("clinic_id", input.clinicId)
      .in("status", ["requested", "pending"])
      .gte("starts_at", nowIso)
      .lte("starts_at", inSevenDays)
      .order("starts_at", { ascending: true })
      .limit(20),
    // 3. Failed external sync/booking attempts (14d). The connector name is
    // joined in TS — the generic embed FK derivation doesn't match this table.
    db
      .from("external_sync_log")
      .select(`id, direction, entity_type, status, message, created_at, integration_id`)
      .eq("clinic_id", input.clinicId)
      .eq("status", "failed")
      .gte("created_at", new Date(now.getTime() - 14 * 86400000).toISOString())
      .order("created_at", { ascending: false })
      .limit(10),
    // 4. Open AI-escalation tasks.
    db
      .from("followup_tasks")
      .select(`id, title, notes, due_at, priority, status, patient_id, appointment_id, location_id, call_log_id, created_at,
               patient:patients(id, first_name, last_name)`)
      .eq("clinic_id", input.clinicId)
      .eq("category", "ai_escalation")
      .in("status", ["open", "in_progress"])
      .order("created_at", { ascending: false })
      .limit(10),
    // 5. Overdue tasks.
    db
      .from("followup_tasks")
      .select(`id, title, due_at, priority, status, patient_id, appointment_id, location_id, call_log_id,
               patient:patients(id, first_name, last_name)`)
      .eq("clinic_id", input.clinicId)
      .in("status", ["open", "in_progress"])
      .not("due_at", "is", null)
      .lt("due_at", nowIso)
      .order("due_at", { ascending: true })
      .limit(10),
    // 6. Failed patient notifications (7d).
    db
      .from("messages")
      .select(`id, channel, template_key, to_address, error, created_at, patient_id, appointment_id`)
      .eq("clinic_id", input.clinicId)
      .eq("status", "failed")
      .gte("created_at", sevenDaysAgo)
      .order("created_at", { ascending: false })
      .limit(10),
    // 7. Cancelled appointments whose slot is still in the future (recoverable).
    db
      .from("appointments")
      .select(`id, starts_at, cancelled_at, location_id,
               patient:patients(id, first_name, last_name, phone),
               appointment_type:appointment_types(name),
               location:locations(name)`)
      .eq("clinic_id", input.clinicId)
      .eq("status", "cancelled")
      .gte("starts_at", nowIso)
      .gte("cancelled_at", sevenDaysAgo)
      .order("starts_at", { ascending: true })
      .limit(10),
    // 8. External integrations failing their last test (or erroring since).
    db
      .from("external_integrations")
      .select(`id, connector, status, last_test_ok, last_test_at, last_error, updated_at`)
      .eq("clinic_id", input.clinicId)
      .eq("status", "active")
      .limit(20),
  ]);

  const openCallbackCallIds = new Set<string>();
  for (const t of (openCallbackTasksRes.data ?? []) as Array<{ call_log_id: string | null; notes: string }>) {
    if (t.call_log_id) openCallbackCallIds.add(t.call_log_id);
    const m = /call:([0-9a-f-]{36})/.exec(t.notes ?? "");
    if (m) openCallbackCallIds.add(m[1]);
  }

  const categories: AttentionCategory[] = [];

  // Connector names for sync-log rows (fetched once, joined in TS).
  const { data: integRows } = await db
    .from("external_integrations")
    .select("id, connector")
    .eq("clinic_id", input.clinicId);
  const connectorById = new Map<string, string>();
  for (const row of (integRows ?? []) as Array<{ id: string; connector: string }>) {
    connectorById.set(row.id, row.connector);
  }

  // ── 1. Missed-call callbacks ──────────────────────────────────────────────
  type CallRow = {
    id: string;
    from_number: string;
    status: string;
    started_at: string | null;
    outcome: string;
    patient_id: string | null;
    patient: unknown;
  };
  const missedItems: AttentionItem[] = ((missedCallsRes.data ?? []) as unknown as CallRow[])
    .filter((c) => !openCallbackCallIds.has(c.id))
    .slice(0, 8)
    .map((c) => {
      const patientName = nameOf(c.patient);
      return {
        id: c.id,
        kind: "missed_call",
        title: patientName || c.from_number || "Unknown caller",
        detail: `${c.status.replace("_", " ")} — needs a callback task`,
        href: "/calls",
        at: c.started_at,
        overdue: false,
        priority: "high" as const,
        canCreateTask: true,
        taskSeed: {
          title: `Return call — ${patientName || c.from_number || "unknown number"}`,
          category: "callback",
          priority: "high" as const,
          patientId: c.patient_id,
          callLogId: c.id,
        },
      };
    });
  categories.push({
    key: "missed_calls",
    label: "Missed-call callbacks",
    description: "Inbound calls that ended without an answer and have no open callback task.",
    count: missedItems.length,
    items: missedItems,
  });

  // ── 2. Unconfirmed appointments ───────────────────────────────────────
  type ApptRow = {
    id: string;
    starts_at: string;
    status: string;
    source: string;
    location_id: string;
    patient: unknown;
    appointment_type: unknown;
    location: unknown;
  };
  const unconfirmedRaw = ((unconfirmedRes.data ?? []) as unknown as ApptRow[]).filter(
    (a) => input.allowedLocationIds === "all" || apptLoc.values.includes(a.location_id),
  );
  const unconfirmedItems: AttentionItem[] = unconfirmedRaw.slice(0, 8).map((a) => {
    const type = oneOf(a.appointment_type) as { name?: string } | null;
    const loc = oneOf(a.location) as { name?: string } | null;
    const patientName = nameOf(a.patient);
    const startsSoon = new Date(a.starts_at).getTime() - now.getTime() < 48 * 3600_000;
    return {
      id: a.id,
      kind: "unconfirmed_appointment",
      title: `${patientName || "Unknown patient"} — ${type?.name ?? "appointment"}`,
      detail: `${loc?.name ? `${loc.name} · ` : ""}status ${a.status} · booked via ${a.source}`,
      href: `/calendar?focus=${a.id}`,
      at: a.starts_at,
      overdue: startsSoon,
      priority: startsSoon ? ("high" as const) : ("normal" as const),
      canCreateTask: true,
      taskSeed: {
        title: `Confirm appointment — ${patientName || "patient"}`,
        category: "unconfirmed_appointment",
        priority: "normal" as const,
        patientId: (oneOf(a.patient) as { id?: string } | null)?.id ?? null,
        appointmentId: a.id,
        locationId: a.location_id,
        dueAt: a.starts_at,
      },
    };
  });
  categories.push({
    key: "unconfirmed_appointments",
    label: "Unconfirmed appointments",
    description: "Requested/pending appointments starting in the next 7 days.",
    count: unconfirmedItems.length,
    items: unconfirmedItems,
  });

  // ── 3. Failed bookings & sync attempts ────────────────────────────────
  type SyncRow = {
    id: string;
    direction: string;
    entity_type: string;
    status: string;
    message: string;
    created_at: string;
    integration_id: string;
  };
  const syncItems: AttentionItem[] = ((syncFailuresRes.data ?? []) as unknown as SyncRow[]).map((s) => ({
    id: s.id,
    kind: "failed_sync",
    title: `${connectorById.get(s.integration_id) ?? "external system"} ${s.direction} sync failed`,
    detail: s.message?.slice(0, 140) || `${s.entity_type} could not be synchronized`,
    href: "/settings/external",
    at: s.created_at,
    overdue: false,
    priority: "high" as const,
    canCreateTask: false, // fixed via retry tools in Settings → External systems
    taskSeed: null,
  }));
  categories.push({
    key: "failed_bookings",
    label: "Failed bookings & syncs",
    description: "External-system sync attempts that failed and need a retry or review.",
    count: syncItems.length,
    items: syncItems,
  });

  // ── 4. AI escalations ─────────────────────────────────────────────────────
  type TaskRow = {
    id: string;
    title: string;
    notes: string;
    due_at: string | null;
    priority: string;
    status: string;
    patient_id: string | null;
    appointment_id: string | null;
    location_id: string | null;
    call_log_id: string | null;
    created_at: string;
    patient: unknown;
  };
  const escalationRaw = ((aiEscalationsRes.data ?? []) as unknown as TaskRow[]).filter(
    (t) => input.allowedLocationIds === "all" || !t.location_id || taskLoc.values.includes(t.location_id),
  );
  const escalationItems: AttentionItem[] = escalationRaw.slice(0, 8).map((t) => ({
    id: t.id,
    kind: "ai_escalation",
    title: t.title,
    detail: t.status === "open" ? "Open escalation task — review and call the patient back" : "In progress",
    href: "/follow-ups",
    at: t.due_at ?? t.created_at,
    overdue: t.due_at ? new Date(t.due_at).getTime() < now.getTime() : false,
    priority: "high" as const,
    canCreateTask: false, // the task already exists — resolution happens in Follow-ups
    taskSeed: null,
  }));
  categories.push({
    key: "ai_escalations",
    label: "AI escalations",
    description: "Calls the AI receptionist could not fully handle — a human must follow up.",
    count: escalationItems.length,
    items: escalationItems,
  });

  // ── 5. Overdue follow-ups ─────────────────────────────────────────────────
  const overdueRaw = ((overdueTasksRes.data ?? []) as unknown as TaskRow[]).filter(
    (t) => input.allowedLocationIds === "all" || !t.location_id || taskLoc.values.includes(t.location_id),
  );
  const overdueItems: AttentionItem[] = overdueRaw.slice(0, 8).map((t) => {
    const patientName = nameOf(t.patient);
    return {
      id: t.id,
      kind: "overdue_task",
      title: t.title,
      detail: patientName ? `Past due · ${patientName}` : "Past its due date",
      href: "/follow-ups",
      at: t.due_at,
      overdue: true,
      priority: t.priority === "urgent" || t.priority === "high" ? ("high" as const) : ("normal" as const),
      canCreateTask: false,
      taskSeed: null,
    };
  });
  categories.push({
    key: "overdue_followups",
    label: "Overdue follow-ups",
    description: "Open tasks that slipped past their due date.",
    count: overdueItems.length,
    items: overdueItems,
  });

  // ── 6. Failed patient notifications ───────────────────────────────────────
  type MsgRow = {
    id: string;
    channel: string;
    template_key: string;
    to_address: string;
    error: string | null;
    created_at: string;
  };
  const failedMsgItems: AttentionItem[] = ((failedMessagesRes.data ?? []) as unknown as MsgRow[]).map((m) => ({
    id: m.id,
    kind: "failed_notification",
    title: `${m.channel === "sms" ? "SMS" : "Email"} to ${m.to_address} failed`,
    detail: m.error?.slice(0, 140) || `${m.template_key} could not be delivered`,
    href: "/messages",
    at: m.created_at,
    overdue: false,
    priority: "normal" as const,
    canCreateTask: false, // retried in-place from Messages (Re-queue)
    taskSeed: null,
  }));
  categories.push({
    key: "failed_notifications",
    label: "Failed notifications",
    description: "Patient messages that could not be delivered — retry from Messages.",
    count: failedMsgItems.length,
    items: failedMsgItems,
  });

  // ── 7. Cancelled appointments awaiting recovery ───────────────────────────
  const cancelledRaw = ((cancelledRes.data ?? []) as unknown as ApptRow[]).filter(
    (a) => input.allowedLocationIds === "all" || apptLoc.values.includes(a.location_id),
  );
  const cancelledItems: AttentionItem[] = cancelledRaw.slice(0, 8).map((a) => {
    const type = oneOf(a.appointment_type) as { name?: string } | null;
    const patientName = nameOf(a.patient);
    return {
      id: a.id,
      kind: "cancelled_recovery",
      title: `Freed slot — ${patientName || "patient"}'s ${type?.name ?? "appointment"}`,
      detail: "Cancelled while still upcoming — fill from the waitlist or rebook",
      href: `/calendar?focus=${a.id}`,
      at: a.starts_at,
      overdue: false,
      priority: "normal" as const,
      canCreateTask: true,
      taskSeed: {
        title: `Recover cancelled slot — ${type?.name ?? "appointment"} ${new Date(a.starts_at).toLocaleDateString("en-US")}`,
        category: "cancellation_recovery",
        priority: "normal" as const,
        patientId: (oneOf(a.patient) as { id?: string } | null)?.id ?? null,
        appointmentId: a.id,
        locationId: a.location_id,
        dueAt: a.starts_at,
      },
    };
  });
  categories.push({
    key: "cancelled_recovery",
    label: "Cancelled appointments to recover",
    description: "Upcoming slots that were cancelled — waitlist candidates may fill them.",
    count: cancelledItems.length,
    items: cancelledItems,
  });

  // ── 8. Integration failures ───────────────────────────────────────────────
  type IntegRow = {
    id: string;
    connector: string;
    status: string;
    last_test_ok: boolean | null;
    last_test_at: string | null;
    last_error: string | null;
    updated_at: string;
  };
  const integrationItems: AttentionItem[] = ((failingIntegrationsRes.data ?? []) as unknown as IntegRow[])
    .filter((i) => i.last_test_ok === false)
    .map((i) => ({
      id: i.id,
      kind: "integration_failure",
      title: `${i.connector} connection failing`,
      detail: i.last_error?.slice(0, 140) || "Last connection test did not pass",
      href: "/settings/external",
      at: i.last_test_at ?? i.updated_at,
      overdue: false,
      priority: "high" as const,
      canCreateTask: false, // fixed via Test connection in Settings → External systems
      taskSeed: null,
    }));
  categories.push({
    key: "integration_failures",
    label: "Integration failures",
    description: "Connected external systems whose latest health check failed.",
    count: integrationItems.length,
    items: integrationItems,
  });

  const total = categories.reduce((sum, c) => sum + c.count, 0);
  return { total, categories };
}
