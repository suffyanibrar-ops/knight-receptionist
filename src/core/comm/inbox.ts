/**
 * Unified inbox (spec §3C/§9): conversations from SMS/email threads the
 * clinic already has — inbound patient replies (ingested by the Twilio SMS
 * webhook), system sends (confirmations/reminders) and staff quick replies —
 * grouped per patient, with assignment, read state and quick replies.
 *
 * Grouping rule: a conversation is keyed by patient when the message carries
 * a patient_id; otherwise by the address/number itself (unknown senders).
 * There is no second message store — this module reads the same `messages`
 * rows the delivery pipeline writes.
 */

import { randomUUID } from "node:crypto";
import { dbAdmin } from "@/db/client";
import { errors } from "@/lib/errors";
import type { MessageRow } from "@/db/row-types-phase4";

export interface InboxConversation {
  /** Stable grouping key: `p:<patientId>` or `a:<address>`. */
  threadKey: string;
  patientId: string | null;
  /** Display label: patient name, or the raw address/number. */
  label: string;
  address: string;
  channel: string;
  lastDirection: "inbound" | "outbound";
  lastBodyPreview: string;
  lastAt: string;
  /** Inbound messages not yet marked read by staff. */
  unread: number;
  /** Staff user id assigned to this conversation, when set. */
  assignedTo: string | null;
  smsConsent: boolean | null;
}

interface ThreadAcc {
  rows: MessageRow[];
  patientId: string | null;
  address: string;
}

function threadKeyFor(row: MessageRow): string {
  if (row.patient_id) return `p:${row.patient_id}`;
  return `a:${row.to_address.toLowerCase()}`;
}

function preview(body: string): string {
  const clean = body.replace(/\s+/g, " ").trim();
  return clean.length > 80 ? `${clean.slice(0, 77)}…` : clean;
}

/** Group the clinic's recent messages into conversations, newest first. */
export function buildConversations(messages: MessageRow[], patients: Map<string, { first_name: string; last_name: string; sms_consent: boolean | null }>): InboxConversation[] {
  const threads = new Map<string, ThreadAcc>();
  for (const row of messages) {
    const key = threadKeyFor(row);
    const acc = threads.get(key) ?? { rows: [], patientId: row.patient_id ?? null, address: row.to_address };
    acc.rows.push(row);
    if (!acc.patientId && row.patient_id) acc.patientId = row.patient_id;
    threads.set(key, acc);
  }

  const conversations: InboxConversation[] = [];
  for (const [threadKey, acc] of threads) {
    const sorted = [...acc.rows].sort((a, b) => a.created_at.localeCompare(b.created_at));
    const last = sorted[sorted.length - 1];
    // "Unread" means an inbound message staff have not opened yet. System
    // outbound rows (queued/sent) never count.
    const unread = sorted.filter((r) => r.direction === "inbound" && !r.read_at).length;
    const assignedTo = [...sorted].reverse().find((r) => r.direction === "inbound" && r.assigned_to)?.assigned_to ?? null;
    const patient = acc.patientId ? patients.get(acc.patientId) : undefined;
    const label = patient
      ? `${patient.first_name} ${patient.last_name}`.trim()
      : acc.address || "Unknown contact";
    conversations.push({
      threadKey,
      patientId: acc.patientId,
      label,
      address: acc.address,
      channel: last.channel,
      lastDirection: last.direction === "inbound" ? "inbound" : "outbound",
      lastBodyPreview: preview(last.body),
      lastAt: last.created_at,
      unread,
      assignedTo,
      smsConsent: patient ? patient.sms_consent : null,
    });
  }
  conversations.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  return conversations;
}

export async function loadInbox(clinicId: string, limit = 300): Promise<{ conversations: InboxConversation[]; patients: Map<string, { first_name: string; last_name: string; sms_consent: boolean | null }> }> {
  const db = dbAdmin();
  const { data, error } = await db
    .from("messages")
    .select("*")
    .eq("clinic_id", clinicId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw errors.internal();
  const messages = (data ?? []) as unknown as MessageRow[];
  const patientIds = [...new Set(messages.map((m) => m.patient_id).filter((v): v is string => Boolean(v)))];
  const patients = new Map<string, { first_name: string; last_name: string; sms_consent: boolean | null }>();
  if (patientIds.length > 0) {
    const { data: patientRows } = await db
      .from("patients")
      .select("id, first_name, last_name, sms_consent")
      .eq("clinic_id", clinicId)
      .in("id", patientIds);
    for (const p of (patientRows ?? []) as Array<{ id: string; first_name: string; last_name: string; sms_consent: boolean | null }>) {
      patients.set(p.id, { first_name: p.first_name, last_name: p.last_name, sms_consent: p.sms_consent });
    }
  }
  return { conversations: buildConversations(messages, patients), patients };
}

export async function loadThread(clinicId: string, threadKey: string, limit = 100): Promise<MessageRow[]> {
  const db = dbAdmin();
  if (threadKey.startsWith("p:")) {
    const patientId = threadKey.slice(2);
    const { data, error } = await db
      .from("messages")
      .select("*")
      .eq("clinic_id", clinicId)
      .eq("patient_id", patientId)
      .order("created_at", { ascending: true })
      .limit(limit);
    if (error) throw errors.internal();
    return (data ?? []) as unknown as MessageRow[];
  }
  const address = threadKey.slice(2);
  const { data, error } = await db
    .from("messages")
    .select("*")
    .eq("clinic_id", clinicId)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) throw errors.internal();
  const rows = (data ?? []) as unknown as MessageRow[];
  return rows.filter((r) => !r.patient_id && r.to_address.toLowerCase() === address.toLowerCase());
}

/** Mark every unread inbound message in a thread as read. */
export async function markThreadRead(clinicId: string, threadKey: string): Promise<void> {
  const db = dbAdmin();
  const now = new Date().toISOString();
  const rows = await loadThread(clinicId, threadKey, 300);
  const unreadIds = rows.filter((r) => r.direction === "inbound" && !r.read_at).map((r) => r.id);
  for (const id of unreadIds) {
    await db.from("messages").update({ read_at: now }).eq("clinic_id", clinicId).eq("id", id);
  }
}

/**
 * Assign a conversation to a staff member (assignment rides the thread's
 * inbound messages; unassign with null).
 */
export async function assignThread(clinicId: string, threadKey: string, userId: string | null): Promise<void> {
  const db = dbAdmin();
  const now = new Date().toISOString();
  const rows = await loadThread(clinicId, threadKey, 300);
  const inboundIds = rows.filter((r) => r.direction === "inbound").map((r) => r.id);
  for (const id of inboundIds) {
    await db.from("messages").update({ assigned_to: userId, updated_at: now }).eq("clinic_id", clinicId).eq("id", id);
  }
}

export interface QuickReply {
  key: string;
  body: string;
}

/** Enabled SMS templates double as quick-reply snippets (spec §3C). */
export async function listQuickReplies(clinicId: string): Promise<QuickReply[]> {
  const db = dbAdmin();
  const { data, error } = await db
    .from("message_templates")
    .select("template_key, body")
    .eq("clinic_id", clinicId)
    .eq("channel", "sms")
    .eq("enabled", 1)
    .limit(30);
  if (error) throw errors.internal();
  return ((data ?? []) as Array<{ template_key: string; body: string }>)
    .filter((t) => !t.template_key.startsWith("clinic_notify"))
    .map((t) => ({ key: t.template_key, body: t.body }));
}

const QUICK_REPLY_LABELS: Record<string, string> = {
  appointment_confirmation: "Confirm details",
  reminder_24h: "24h reminder",
  cancellation: "Cancellation notice",
  missed_call: "Sorry we missed you",
  recipient_verification: "Verify recipient",
};

export function quickReplyLabel(key: string): string {
  return QUICK_REPLY_LABELS[key] ?? key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Send a staff quick reply inside a conversation. Consent is enforced
 * (spec §12): an SMS reply is refused when the patient has opted out.
 * Idempotent per compose via the returned message row; template_key marks
 * the row as a staff quick reply so the log view can distinguish it.
 */
export async function sendQuickReply(input: {
  clinicId: string;
  threadKey: string;
  body: string;
  actorUserId: string;
}): Promise<{ sent: boolean; messageId?: string; error?: string }> {
  const body = input.body.trim().slice(0, 900);
  if (!body) return { sent: false, error: "Write a message first." };
  const db = dbAdmin();

  // Resolve the destination: prefer the patient record's phone, fall back to
  // the thread address (unknown senders).
  let toAddress = "";
  let patientId: string | null = null;
  let smsConsent: boolean | null = null;
  if (input.threadKey.startsWith("p:")) {
    patientId = input.threadKey.slice(2);
    const { data } = await db
      .from("patients")
      .select("id, phone, email, sms_consent, contact_pref")
      .eq("clinic_id", input.clinicId)
      .eq("id", patientId)
      .single();
    if (!data) return { sent: false, error: "This patient no longer exists." };
    const p = data as { phone: string | null; email: string | null; sms_consent: boolean | null; contact_pref: string | null };
    toAddress = p.phone ?? "";
    smsConsent = p.sms_consent;
    if (smsConsent === false) {
      return { sent: false, error: "This patient has opted out of texts. Update their contact preferences first." };
    }
    if (!toAddress) return { sent: false, error: "This patient has no phone number on file." };
  } else {
    toAddress = input.threadKey.slice(2);
  }
  if (!toAddress) return { sent: false, error: "No destination address on this conversation." };

  // Canned snippets and staff drafts must never reach a patient with raw
  // {{placeholder}} tokens: render against the thread's patient + next
  // appointment context (spec §3C, §16 — unresolved vars resolve to registry
  // fallbacks, never raw braces).
  const { buildTemplateVars, renderTemplate } = await import("@/core/comm/template-content");
  const { data: clinicRow } = await db
    .from("clinics")
    .select("name, timezone, settings")
    .eq("id", input.clinicId)
    .single();
  const clinic = clinicRow as { name?: string; timezone?: string; settings?: { contact_phone?: string; address?: string } | null } | null;
  let appointmentContext: { starts_at?: string | null; type_name?: string | null; provider_name?: string | null; location_name?: string | null } = {};
  if (patientId) {
    const { data: appt } = await db
      .from("appointments")
      .select("starts_at, status, type:appointment_types(name), provider:providers(name), location:locations(name)")
      .eq("clinic_id", input.clinicId)
      .eq("patient_id", patientId)
      .gt("starts_at", new Date().toISOString())
      .in("status", ["requested", "pending", "confirmed"])
      .order("starts_at", { ascending: true })
      .limit(1)
      .single();
    if (appt) {
      const a = appt as unknown as {
        starts_at: string;
        type?: { name?: string } | Array<{ name?: string }>;
        provider?: { name?: string } | Array<{ name?: string }>;
        location?: { name?: string } | Array<{ name?: string }>;
      };
      const one = <T,>(v: T | T[] | undefined): T | undefined => (Array.isArray(v) ? v[0] : v);
      appointmentContext = {
        starts_at: a.starts_at,
        type_name: one(a.type)?.name ?? null,
        provider_name: one(a.provider)?.name ?? null,
        location_name: one(a.location)?.name ?? null,
      };
    }
  }
  let patientName: string | null = null;
  let patientFirstName: string | null = null;
  if (patientId) {
    const { data: prow } = await db.from("patients").select("first_name, last_name").eq("id", patientId).single();
    const p = prow as { first_name?: string; last_name?: string } | null;
    patientName = p ? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() : null;
    patientFirstName = p?.first_name ?? null;
  }
  const vars = buildTemplateVars({
    clinicName: clinic?.name ?? "Your clinic",
    clinicPhone: clinic?.settings?.contact_phone ?? null,
    clinicAddress: clinic?.settings?.address ?? null,
    patientName,
    patientFirstName,
    startsAt: appointmentContext.starts_at ?? null,
    providerName: appointmentContext.provider_name ?? null,
    locationName: appointmentContext.location_name ?? null,
    appointmentTypeName: appointmentContext.type_name ?? null,
    timezone: clinic?.timezone ?? null,
  });
  const rendered = renderTemplate({ body }, vars);
  const sendBody = rendered.body;

  const now = new Date().toISOString();
  const id = randomUUID();
  const { data: threadRows } = await db
    .from("messages")
    .select("id, direction, read_at")
    .eq("clinic_id", input.clinicId)
    .eq("patient_id", patientId ?? "")
    .order("created_at", { ascending: false })
    .limit(50);
  const unreadIds = ((threadRows ?? []) as Array<{ id: string; direction: string; read_at: string | null }>)
    .filter((r) => r.direction === "inbound" && !r.read_at)
    .map((r) => r.id);

  await db.from("messages").insert({
    id,
    clinic_id: input.clinicId,
    channel: "sms",
    direction: "outbound",
    template_key: "staff_quick_reply",
    to_address: toAddress,
    patient_id: patientId,
    subject: null,
    body: sendBody,
    status: "queued",
    provider: "quick_reply",
    created_at: now,
  });

  // Sending a reply implies the conversation was handled: mark inbound read.
  for (const mid of unreadIds) {
    await db.from("messages").update({ read_at: now }).eq("clinic_id", clinicId).eq("id", mid);
  }

  // Deliver through the same provider pipeline as every other SMS send.
  const { sendMessage } = await import("@/core/comm/providers");
  try {
    const result = await sendMessage({
      channel: "sms",
      to: toAddress,
      body: sendBody,
      clinicId: input.clinicId,
      locationId: null,
    });
    await db
      .from("messages")
      .update({
        status: result.ok ? "sent" : "failed",
        provider: result.ok ? result.provider : "quick_reply",
        provider_ref: result.providerRef ?? null,
        error: result.error ?? null,
        sent_at: result.ok ? now : null,
      })
      .eq("clinic_id", input.clinicId)
      .eq("id", id);
    return { sent: result.ok, messageId: id, error: result.ok ? undefined : result.error };
  } catch (err) {
    const message = err instanceof Error ? err.message : "send failed";
    await db.from("messages").update({ status: "failed", error: message }).eq("clinic_id", input.clinicId).eq("id", id);
    return { sent: false, messageId: id, error: message };
  }
}

/**
 * Render a canned snippet for a specific conversation (patient + next
 * appointment) — the composer preview, mirroring sendQuickReply's rendering.
 */
export async function renderQuickReplyPreview(clinicId: string, threadKey: string, templateKey: string): Promise<string> {
  const db = dbAdmin();
  const { data: tpl } = await db
    .from("message_templates")
    .select("body")
    .eq("clinic_id", clinicId)
    .eq("channel", "sms")
    .eq("template_key", templateKey)
    .eq("enabled", 1)
    .single();
  const rawBody = (tpl as { body?: string } | null)?.body;
  if (!rawBody) return "";

  // Reuse the exact rendering context sendQuickReply builds.
  const patientId = threadKey.startsWith("p:") ? threadKey.slice(2) : null;
  const { buildTemplateVars, renderTemplate } = await import("@/core/comm/template-content");
  const { data: clinicRow } = await db.from("clinics").select("name, timezone, settings").eq("id", clinicId).single();
  const clinic = clinicRow as { name?: string; timezone?: string; settings?: { contact_phone?: string; address?: string } | null } | null;
  let appointmentContext: { starts_at?: string | null; type_name?: string | null; provider_name?: string | null; location_name?: string | null } = {};
  if (patientId) {
    const { data: appt } = await db
      .from("appointments")
      .select("starts_at, status, type:appointment_types(name), provider:providers(name), location:locations(name)")
      .eq("clinic_id", clinicId)
      .eq("patient_id", patientId)
      .gt("starts_at", new Date().toISOString())
      .in("status", ["requested", "pending", "confirmed"])
      .order("starts_at", { ascending: true })
      .limit(1)
      .single();
    if (appt) {
      const a = appt as unknown as {
        starts_at: string;
        type?: { name?: string } | Array<{ name?: string }>;
        provider?: { name?: string } | Array<{ name?: string }>;
        location?: { name?: string } | Array<{ name?: string }>;
      };
      const one = <T,>(v: T | T[] | undefined): T | undefined => (Array.isArray(v) ? v[0] : v);
      appointmentContext = {
        starts_at: a.starts_at,
        type_name: one(a.type)?.name ?? null,
        provider_name: one(a.provider)?.name ?? null,
        location_name: one(a.location)?.name ?? null,
      };
    }
  }
  let patientName: string | null = null;
  let patientFirstName: string | null = null;
  if (patientId) {
    const { data: prow } = await db.from("patients").select("first_name, last_name").eq("id", patientId).single();
    const p = prow as { first_name?: string; last_name?: string } | null;
    patientName = p ? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() : null;
    patientFirstName = p?.first_name ?? null;
  }
  const vars = buildTemplateVars({
    clinicName: clinic?.name ?? "Your clinic",
    clinicPhone: clinic?.settings?.contact_phone ?? null,
    clinicAddress: clinic?.settings?.address ?? null,
    patientName,
    patientFirstName,
    startsAt: appointmentContext.starts_at ?? null,
    providerName: appointmentContext.provider_name ?? null,
    locationName: appointmentContext.location_name ?? null,
    appointmentTypeName: appointmentContext.type_name ?? null,
    timezone: clinic?.timezone ?? null,
  });
  return renderTemplate({ body: rawBody }, vars).body;
}
