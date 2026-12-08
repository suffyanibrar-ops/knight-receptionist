import { createHash, randomUUID } from "crypto";
import { dbAdmin } from "@/db/client";
import { nowIso } from "@/db/sqlite/query";
import type { CallLogRow, CallStatus } from "@/db/row-types";
import type { ClinicRow } from "@/db/types";
import { writeAudit } from "@/core/audit";

export interface IngestCallInput {
  clinicId: string;
  externalId: string;
  direction?: "inbound" | "outbound";
  fromNumber?: string;
  toNumber?: string;
  status?: CallStatus;
  startedAt?: string | null;
  endedAt?: string | null;
  durationSec?: number | null;
  recordingUrl?: string | null;
  outcome?: string;
  summary?: CallLogRow["summary"];
  patientId?: string | null;
  appointmentId?: string | null;
  /** Location this call belongs to (resolved from the dialed number). */
  locationId?: string | null;
  source?: "retell" | "twilio_voice" | "mock" | "test";
  raw?: Record<string, unknown>;
}

/** Idempotent upsert keyed on (clinic_id, external_id). */
export async function upsertCallLog(input: IngestCallInput): Promise<CallLogRow> {
  const db = dbAdmin();
  const { data: existing } = await db
    .from("call_logs")
    .select("id")
    .eq("clinic_id", input.clinicId)
    .eq("external_id", input.externalId)
    .maybeSingle();

  const patch = {
    direction: input.direction ?? "inbound",
    from_number: input.fromNumber ?? "",
    to_number: input.toNumber ?? "",
    status: input.status ?? "completed",
    started_at: input.startedAt ?? null,
    ended_at: input.endedAt ?? null,
    duration_sec: input.durationSec ?? null,
    recording_url: input.recordingUrl ?? null,
    outcome: input.outcome ?? "",
    summary: input.summary ?? {},
    patient_id: input.patientId ?? null,
    appointment_id: input.appointmentId ?? null,
    source: input.source ?? "retell",
    raw: input.raw ?? {},
  };
  // location_id participates in the INSERT but is only patched on UPDATE when
  // provided — a later webhook event without location data must never wipe
  // the location resolved at call start.
  const patchUpdate = input.locationId !== undefined ? { ...patch, location_id: input.locationId } : patch;

  if (existing) {
    const { data, error } = await db
      .from("call_logs")
      .update(patchUpdate)
      .eq("id", existing.id)
      .select()
      .single();
    if (error || !data) throw new Error(error?.message ?? "call_logs update failed");
    return data as CallLogRow;
  }

  const { data, error } = await db
    .from("call_logs")
    .insert({ clinic_id: input.clinicId, external_id: input.externalId, location_id: input.locationId ?? null, ...patch })
    .select()
    .single();
  if (error || !data) throw new Error(error?.message ?? "call_logs insert failed");
  return data as CallLogRow;
}

export async function appendCallEvent(
  clinicId: string,
  callLogId: string,
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  // occurred_at is NOT NULL with no default in the schema — the insert must
  // supply it explicitly (QA regression: missing column failed every live
  // tool-logging write and the AI Test Studio transcript persistence).
  const { error } = await dbAdmin().from("call_events").insert({
    clinic_id: clinicId,
    call_log_id: callLogId,
    event_type: eventType,
    payload,
    occurred_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
}

/**
 * Record a raw webhook delivery. Returns false when this exact body was
 * already processed (Retell retries the identical request — sha256 dedupe).
 */
export async function recordWebhookDelivery(input: {
  provider: "retell" | "twilio" | "mock";
  rawBody: string;
  eventType: string;
  externalId: string;
  clinicId: string | null;
  status: "processed" | "invalid" | "unmatched" | "error";
  payload: Record<string, unknown>;
}): Promise<boolean> {
  // Dedupe scope: only *processed* deliveries claim the plain body hash, so a
  // genuine retry of the same body (e.g. after a key rotation made an earlier
  // attempt fail signature verification, or an agent config was published late)
  // is still processed. Rejections are recorded with a status-scoped hash so
  // they can never block a legitimate delivery ("dedupe poisoning").
  const rawHash =
    input.status === "processed"
      ? createHash("sha256").update(input.rawBody).digest("hex")
      : createHash("sha256").update(`${input.status}:${input.rawBody}`).digest("hex");
  const { error } = await dbAdmin().from("webhook_events").insert({
    provider: input.provider,
    raw_hash: rawHash,
    event_type: input.eventType,
    external_id: input.externalId,
    clinic_id: input.clinicId,
    status: input.status,
    payload: input.payload,
    // received_at is NOT NULL and has no builder default — it must be set
    // explicitly or every dedupe/audit insert silently fails (regression
    // caught by the Twilio SMS webhook tests).
    received_at: nowIso(),
  });
  if (!error) return true;
  if (error.code === "23505") return false; // duplicate delivery
  throw new Error(error.message);
}

export async function listCalls(
  clinicId: string,
  opts: { status?: string; source?: string; limit?: number } = {},
): Promise<CallLogRow[]> {
  let q = dbAdmin()
    .from("call_logs")
    .select("*, patient:patients(id, first_name, last_name)")
    .eq("clinic_id", clinicId)
    .order("started_at", { ascending: false, nullsFirst: false })
    .limit(opts.limit ?? 100);
  if (opts.status) q = q.eq("status", opts.status);
  if (opts.source) q = q.eq("source", opts.source);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as CallLogRow[];
}

/**
 * Create a staff callback task for a call. Idempotent per call: if a task
 * referencing this call already exists (AI pipeline or a previous manual
 * callback), we report it instead of stacking duplicates.
 */
export async function createCallbackTask(input: {
  clinicId: string;
  actorUserId: string;
  call: CallLogRow;
}): Promise<{ created: boolean; taskId: string | null }> {
  const db = dbAdmin();
  if (input.call.id) {
    const { data: existing } = await db
      .from("followup_tasks")
      .select("id, status")
      .eq("clinic_id", input.clinicId)
      .like("notes", `%call:${input.call.id}%`)
      .eq("status", "open")
      .maybeSingle();
    if (existing) return { created: false, taskId: (existing as { id: string }).id };
  }

  const patient = oneOf(input.call as unknown as { patient: unknown }) as {
    id: string;
    first_name?: string;
    last_name?: string;
  } | null;
  const patientLabel = patient ? `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() : "";
  const { data, error } = await db
    .from("followup_tasks")
    .insert({
      clinic_id: input.clinicId,
      title: `Return call — ${patientLabel || input.call.from_number || "unknown number"}`,
      notes: `Callback requested from the Calls view for ${input.call.from_number} (call:${input.call.id}). ${input.call.outcome ? `Last outcome: ${input.call.outcome}.` : ""}`,
      status: "open",
      source: "staff",
      patient_id: patient?.id ?? input.call.patient_id ?? null,
      assignee_user_id: input.actorUserId,
      created_by: input.actorUserId,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error((error as { message?: string } | null)?.message ?? "insert failed");
  return { created: true, taskId: (data as { id: string }).id };
}

function oneOf(v: unknown): Record<string, unknown> | null {
  if (v == null) return null;
  return (Array.isArray(v) ? (v[0] ?? null) : v) as Record<string, unknown> | null;
}

export async function getCall(clinicId: string, id: string): Promise<CallLogRow> {
  const { data, error } = await dbAdmin()
    .from("call_logs")
    .select("*, patient:patients(id, first_name, last_name, phone)")
    .eq("clinic_id", clinicId)
    .eq("id", id)
    .maybeSingle();
  if (error || !data) throw new Error("call not found");
  return data as CallLogRow;
}

// ── transcript handling ───────────────────────────────────────────────

export type TranscriptState = "available" | "empty" | "unavailable" | "failed_call";

/**
 * Honest categorization of what transcript content exists for a call.
 * "unavailable" (no transcript object at all) and "empty" (provider supplied
 * an empty transcript) are deliberately distinct — staff should never wonder
 * whether something failed to load or simply wasn't captured.
 */
export function transcriptState(call: Pick<CallLogRow, "status" | "summary">): TranscriptState {
  if (["failed", "no_answer"].includes(call.status)) return "failed_call";
  const t = call.summary?.transcript;
  if (!Array.isArray(t)) return "unavailable";
  if (t.length === 0) return "empty";
  return "available";
}

/**
 * Audit trail for transcript access — every read of transcript content is
 * recorded (who, which call, when). Complies with the transcript-security
 * requirement; failures never block the read itself.
 */
export async function recordTranscriptAccess(input: {
  clinicId: string;
  actorUserId: string | null;
  callLogId: string;
  via: string;
}): Promise<void> {
  try {
    await writeAudit({
      clinicId: input.clinicId,
      actorUserId: input.actorUserId,
      action: "call.transcript_viewed",
      entityType: "call_log",
      entityId: input.callLogId,
      metadata: { via: input.via },
    });
  } catch (err) {
    console.error("[calls] transcript audit failed", err);
  }
}

/**
 * Strip transcript content from a call object for callers without the
 * transcripts permission. Call metadata (status, duration, outcome) remains.
 */
export function stripTranscript<T extends CallLogRow>(call: T): T {
  if (!call.summary?.transcript) return call;
  return {
    ...call,
    summary: { ...call.summary, transcript: undefined },
  };
}

/**
 * Test-call simulator — creates a CLEARLY LABELED test call with fictional
 * data (source='test', 555-000 numbers), runs a scripted set of read-only AI
 * tools against the live scheduling engine, and stores the transcript. No real
 * PHI, no bookings mutated.
 */
export async function runTestCall(
  clinic: ClinicRow,
  actorUserId: string | null,
  toolResults: { name: string; ok: boolean; detail: string }[],
  transcript: { role: "agent" | "caller"; text: string }[],
): Promise<CallLogRow> {
  const externalId = `test_${randomUUID()}`;
  const started = new Date();
  const ended = new Date(started.getTime() + 42_000);

  const call = await upsertCallLog({
    clinicId: clinic.id,
    externalId,
    direction: "inbound",
    fromNumber: "+15550001111", // fictional test number
    toNumber: "+15550002222",
    status: "completed",
    startedAt: started.toISOString(),
    endedAt: ended.toISOString(),
    durationSec: 42,
    outcome: "test_complete",
    source: "test",
    summary: {
      facts: ["Simulated test call — no live telephony involved."],
      patient_statements: ["(fictional caller) I'd like to book an appointment."],
      actions: toolResults.map((t) => `${t.name}: ${t.ok ? "ok" : "failed"} — ${t.detail}`),
      follow_ups: [],
      transcript,
    },
    raw: { simulated: true, actor_user_id: actorUserId, tools: toolResults },
  });

  await appendCallEvent(clinic.id, call.id, "test_call_completed", {
    tools: toolResults,
    labeled: "TEST DATA — simulated, not a real call",
  });
  return call;
}
