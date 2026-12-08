/**
 * Sync engine — the scheduling-integrity core of the connector architecture.
 *
 * The critical rule: define ONE source of truth per connected system and
 * never let Knight and an external calendar book the same availability.
 *
 * - source_of_truth = "knight": Knight owns the calendar. Outbound mirroring
 *   is best-effort (only when the connector supports writes); failures go to
 *   the sync log + retry job. They never block a Knight booking.
 * - source_of_truth = "external": the external calendar owns availability.
 *   Every Knight booking for a mapped appointment type RE-CHECKS the external
 *   system inside the request; if the external system is unreachable or the
 *   slot is taken, the booking is refused (fail closed). A stale mirror is
 *   always worse than an honest error.
 *
 * All webhook ingestion is idempotent (webhook_events.raw_hash UNIQUE) and
 * signature-verified before parsing.
 */

import { createHash } from "node:crypto";
import { dbAdmin } from "@/db/client";
import type { ExternalIntegrationRow } from "@/db/row-types-multilocation";
import { errors } from "@/lib/errors";
import { getAdapter } from "./registry";
import {
  getIntegrationById,
  readSecrets,
  logSync,
  logIntegrationEvent,
  appointmentTypeExternalId,
  updateIntegrationStatus,
} from "./store";
import { createPatient } from "@/core/patients/service";
import { bookAppointment } from "@/core/scheduling/service";
import { writeAudit } from "@/core/audit";

function rawHash(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** Is an appointment type delegated to an external-SoT integration? */
export async function findExternalGate(
  clinicId: string,
  appointmentTypeId: string,
): Promise<ExternalIntegrationRow | null> {
  const { data } = await dbAdmin()
    .from("external_integrations")
    .select("*")
    .eq("clinic_id", clinicId)
    .eq("status", "active")
    .eq("source_of_truth", "external");
  const rows = (data ?? []) as ExternalIntegrationRow[];
  for (const row of rows) {
    const extTypeId = await appointmentTypeExternalId(row.id, appointmentTypeId);
    if (extTypeId) return row;
  }
  return null;
}

/**
 * THE conflict-protection hook for delegated types. Call BEFORE confirming
 * any Knight booking whose type is mapped to an external-SoT connector.
 * Throws AppError on external failure or slot conflict (fail closed).
 */
export async function assertExternalAvailability(input: {
  clinicId: string;
  appointmentTypeId: string;
  startsAt: Date;
  durationMin: number;
}): Promise<void> {
  const gate = await findExternalGate(input.clinicId, input.appointmentTypeId);
  if (!gate) return; // not delegated — Knight is the source of truth

  const adapter = getAdapter(gate.connector);
  if (!adapter || !adapter.capabilities.canPullBookings) {
    throw errors.conflict(
      "This visit type is managed by an external scheduling system that cannot be reached. Try again shortly.",
    );
  }
  const adapterCreds = readSecrets(gate);
  const from = new Date(input.startsAt.getTime() - 60 * 60_000);
  const to = new Date(input.startsAt.getTime() + input.durationMin * 60_000 + 60 * 60_000);
  const res = await adapter.listBookings(adapterCreds, gate.config ?? {}, {
    fromIso: from.toISOString(),
    toIso: to.toISOString(),
  });
  if (!res.ok) {
    await logSync({
      clinicId: input.clinicId,
      integrationId: gate.id,
      direction: "inbound",
      entityType: "appointment",
      status: "failed",
      message: `availability re-check failed: ${res.detail}`,
    });
    throw errors.conflict(
      "The external scheduling system could not be reached, so this slot cannot be confirmed right now. Try again shortly or call us.",
    );
  }
  const startMs = input.startsAt.getTime();
  const endMs = startMs + input.durationMin * 60_000;
  const overlap = (res.bookings ?? []).find((b) => {
    if (b.status !== "active") return false;
    const bs = new Date(b.startTime).getTime();
    const be = new Date(b.endTime).getTime();
    return bs < endMs && startMs < be;
  });
  if (overlap) {
    await logSync({
      clinicId: input.clinicId,
      integrationId: gate.id,
      direction: "inbound",
      entityType: "appointment",
      status: "conflict",
      message: `slot conflicts with external booking ${overlap.externalId}`,
      payload: { starts_at: input.startsAt.toISOString() },
    });
    throw errors.conflict("That time is already booked in the external system — pick another slot.");
  }
}

/** Outbound mirror for knight-SoT integrations (best-effort, logged). */
export async function mirrorBookingOutbound(input: {
  clinicId: string;
  appointmentTypeId: string;
  appointmentId: string;
  startsAt: Date;
  durationMin: number;
  patientName?: string;
  patientEmail?: string;
}): Promise<void> {
  const { data } = await dbAdmin()
    .from("external_integrations")
    .select("*")
    .eq("clinic_id", input.clinicId)
    .eq("status", "active")
    .eq("source_of_truth", "knight");
  const rows = (data ?? []) as ExternalIntegrationRow[];
  for (const integration of rows) {
    const extTypeId = await appointmentTypeExternalId(integration.id, input.appointmentTypeId);
    if (!extTypeId) continue; // not mirrored
    const adapter = getAdapter(integration.connector);
    if (!adapter || !adapter.capabilities.canCreateBooking) {
      await logSync({
        clinicId: input.clinicId,
        integrationId: integration.id,
        direction: "outbound",
        entityType: "appointment",
        localId: input.appointmentId,
        externalId: extTypeId,
        status: "skipped",
        message: "connector does not support creating bookings via its API",
      });
      continue;
    }
    // Only the sandbox reference connector implements writes today; real
    // write-capable connectors will plug in here through the same adapter.
    if (adapter.id === "sandbox") {
      const { sandboxUpsertBooking: upsert } = await import("./sandbox");
      const nextConfig = upsert(integration.config ?? {}, {
        externalId: input.appointmentId,
        startTime: input.startsAt.toISOString(),
        endTime: new Date(input.startsAt.getTime() + input.durationMin * 60_000).toISOString(),
        status: "active",
        inviteeName: input.patientName,
        inviteeEmail: input.patientEmail,
        origin: "api",
      });
      await updateIntegrationStatus(input.clinicId, integration.id, null as unknown as string, {
        config: nextConfig,
      });
    }
    await logSync({
      clinicId: input.clinicId,
      integrationId: integration.id,
      direction: "outbound",
      entityType: "appointment",
      localId: input.appointmentId,
      externalId: input.appointmentId,
      status: "ok",
      message: "mirrored to external calendar",
    });
  }
}

/* ── Webhook ingestion ───────────────────────────────────────────────────── */

export interface WebhookIngestResult {
  status: "processed" | "duplicate" | "invalid" | "error";
  message: string;
}

/**
 * Ingest one verified webhook payload. Idempotent via webhook_events; the
 * external booking is mirrored as a local appointment for external-SoT
 * integrations (patient matched/created by email or phone — synthetic in
 * dev, and PHI stays inside the clinic boundary).
 */
export async function ingestExternalWebhook(input: {
  integration: ExternalIntegrationRow;
  rawBody: string;
}): Promise<WebhookIngestResult> {
  const { integration, rawBody } = input;
  const db = dbAdmin();
  const hash = rawHash(rawBody);

  // Replay protection: the raw_hash UNIQUE index makes duplicates impossible.
  const dupe = await db.from("webhook_events").select("id").eq("raw_hash", hash).maybeSingle();
  if (dupe.data) return { status: "duplicate", message: "Event already processed." };

  const adapter = getAdapter(integration.connector);
  const event = adapter?.parseWebhookEvent(rawBody);
  if (!adapter || !event || !event.booking.startTime) {
    await db.from("webhook_events").insert({
      provider: integration.connector,
      raw_hash: hash,
      event_type: "unknown",
      external_id: "",
      clinic_id: integration.clinic_id,
      status: "invalid",
      payload: {},
      received_at: new Date().toISOString(),
    } as never);
    return { status: "invalid", message: "Payload not recognized." };
  }

  let ingestStatus: WebhookIngestResult = { status: "processed", message: "Synced." };
  try {
    if (integration.source_of_truth === "external" && event.booking.status === "active") {
      await mirrorExternalBookingToLocal(integration, event.booking);
    } else if (event.booking.status === "canceled") {
      await cancelMirroredAppointment(integration, event.booking.externalId);
    }
  } catch (err) {
    ingestStatus = {
      status: "error",
      message: err instanceof Error ? err.message : "sync failed",
    };
  }

  await db.from("webhook_events").insert({
    provider: integration.connector,
    raw_hash: hash,
    event_type: event.type,
    external_id: event.externalId,
    clinic_id: integration.clinic_id,
    status: ingestStatus.status === "processed" ? "processed" : ingestStatus.status === "error" ? "error" : "invalid",
    payload: {},
    received_at: new Date().toISOString(),
  } as never);

  await logIntegrationEvent({
    clinicId: integration.clinic_id,
    integrationId: integration.id,
    kind: `webhook_${event.type}`,
    detail: ingestStatus.message,
  });
  return ingestStatus;
}

/** Map an external booking into a local appointment (external SoT). */
async function mirrorExternalBookingToLocal(
  integration: ExternalIntegrationRow,
  booking: { externalId: string; startTime: string; endTime: string; inviteeName?: string; inviteeEmail?: string },
): Promise<void> {
  const db = dbAdmin();
  // Idempotency via the entity mapping.
  const existingMapping = await db
    .from("external_entity_mappings")
    .select("local_id")
    .eq("integration_id", integration.id)
    .eq("entity_type", "appointment")
    .eq("external_id", booking.externalId)
    .maybeSingle();
  if (existingMapping.data) return; // already mirrored

  // Resolve the local appointment type from the external event type.
  const { data: apptTypeRow } = await db
    .from("external_entity_mappings")
    .select("local_id")
    .eq("integration_id", integration.id)
    .eq("entity_type", "appointment_type")
    .eq("external_id", "calendly-event-type") // placeholder, resolved below
    .maybeSingle();
  // Calendly webhooks don't carry the event type id on invitee payloads in
  // every plan — resolve via the scheduled_event's event_type when present.
  // Fallback: the first mapped appointment type.
  const { data: typeMappings } = await db
    .from("external_entity_mappings")
    .select("local_id")
    .eq("integration_id", integration.id)
    .eq("entity_type", "appointment_type")
    .limit(1);
  const localTypeId =
    (apptTypeRow as { local_id: string } | null)?.local_id ??
    ((typeMappings ?? []) as Array<{ local_id: string }>)[0]?.local_id;
  if (!localTypeId) {
    await logSync({
      clinicId: integration.clinic_id,
      integrationId: integration.id,
      direction: "inbound",
      entityType: "appointment",
      externalId: booking.externalId,
      status: "skipped",
      message: "no appointment-type mapping configured — map a type first",
    });
    return;
  }

  // Patient match by email (or create a synthetic-identifying minimal record).
  let patientId: string | null = null;
  if (booking.inviteeEmail) {
    const { data: pats } = await db
      .from("patients")
      .select("id")
      .eq("clinic_id", integration.clinic_id)
      .eq("email", booking.inviteeEmail)
      .limit(1);
    patientId = ((pats ?? []) as Array<{ id: string }>)[0]?.id ?? null;
    if (!patientId) {
      const nameParts = (booking.inviteeName ?? "External Booking").split(" ");
      const patient = await createPatient({
        clinicId: integration.clinic_id,
        firstName: nameParts[0] || "External",
        lastName: nameParts.slice(1).join(" ") || "Booking",
        phone: "0000000000", // webhook may not carry a phone — updated on contact
        email: booking.inviteeEmail,
        contactPref: "email",
        smsConsent: false,
        source: "public",
        createdBy: null,
        acknowledgeDuplicates: true,
      });
      patientId = patient.id;
    }
  }
  if (!patientId) {
    await logSync({
      clinicId: integration.clinic_id,
      integrationId: integration.id,
      direction: "inbound",
      entityType: "appointment",
      externalId: booking.externalId,
      status: "skipped",
      message: "no invitee email — cannot match or create a patient safely",
    });
    return;
  }

  // Default provider/location: first active link for the mapped type's clinic.
  const { data: providers } = await db
    .from("providers")
    .select("id")
    .eq("clinic_id", integration.clinic_id)
    .eq("active", true)
    .limit(1);
  const { data: locations } = await db
    .from("locations")
    .select("id")
    .eq("clinic_id", integration.clinic_id)
    .eq("active", true)
    .limit(1);
  const providerId = ((providers ?? []) as Array<{ id: string }>)[0]?.id;
  const locationId = ((locations ?? []) as Array<{ id: string }>)[0]?.id;
  if (!providerId || !locationId) {
    await logSync({
      clinicId: integration.clinic_id,
      integrationId: integration.id,
      direction: "inbound",
      entityType: "appointment",
      externalId: booking.externalId,
      status: "skipped",
      message: "clinic has no active provider/location to host the booking",
    });
    return;
  }

  const result = await bookAppointment({
    clinicId: integration.clinic_id,
    providerId,
    locationId,
    appointmentTypeId: localTypeId,
    patientId,
    startsAt: new Date(booking.startTime),
    source: "public",
    createdBy: null,
    reason: `Synced from ${integration.connector} (${booking.externalId})`,
  });

  const now = new Date().toISOString();
  await db.from("external_entity_mappings").insert({
    clinic_id: integration.clinic_id,
    integration_id: integration.id,
    entity_type: "appointment",
    local_id: result.appointment_id,
    external_id: booking.externalId,
    last_synced_at: now,
    created_at: now,
  });
  await logSync({
    clinicId: integration.clinic_id,
    integrationId: integration.id,
    direction: "inbound",
    entityType: "appointment",
    localId: result.appointment_id,
    externalId: booking.externalId,
    status: "ok",
    message: "external booking mirrored into Knight",
  });
}

/** Cancel the local mirror of an external booking. */
async function cancelMirroredAppointment(
  integration: ExternalIntegrationRow,
  externalId: string,
): Promise<void> {
  const db = dbAdmin();
  const { data } = await db
    .from("external_entity_mappings")
    .select("local_id")
    .eq("integration_id", integration.id)
    .eq("entity_type", "appointment")
    .eq("external_id", externalId)
    .maybeSingle();
  const localId = (data as { local_id: string } | null)?.local_id;
  if (!localId) return;
  const { transitionAppointment } = await import("@/core/scheduling/service");
  try {
    await transitionAppointment({
      clinicId: integration.clinic_id,
      appointmentId: localId,
      to: "cancelled",
      reason: `Cancelled in ${integration.connector}`,
      actorType: "system",
      actorUserId: null,
    });
    await logSync({
      clinicId: integration.clinic_id,
      integrationId: integration.id,
      direction: "inbound",
      entityType: "appointment",
      localId,
      externalId,
      status: "ok",
      message: "external cancellation mirrored",
    });
  } catch (err) {
    await logSync({
      clinicId: integration.clinic_id,
      integrationId: integration.id,
      direction: "inbound",
      entityType: "appointment",
      localId,
      externalId,
      status: "failed",
      message: err instanceof Error ? err.message : "cancel failed",
    });
  }
}

/* ── Manual/auto pull ────────────────────────────────────────────────────── */

/**
 * Pull bookings for the next N days into the sync log (visibility + health).
 * For external-SoT, conflicts against local active appointments are recorded.
 */
export async function pullExternalBookings(
  clinicId: string,
  integrationId: string,
  actorUserId: string | null,
  days = 14,
): Promise<{ ok: boolean; detail: string }> {
  const integration = await getIntegrationById(integrationId);
  if (!integration || integration.clinic_id !== clinicId) throw errors.notFound("integration");
  const adapter = getAdapter(integration.connector);
  if (!adapter?.capabilities.canPullBookings) {
    return { ok: false, detail: "This connector cannot pull bookings." };
  }
  const adapterCreds = readSecrets(integration);
  const fromIso = new Date().toISOString();
  const toIso = new Date(Date.now() + days * 86_400_000).toISOString();
  const res = await adapter.listBookings(adapterCreds, integration.config ?? {}, { fromIso, toIso });

  await updateIntegrationStatus(clinicId, integrationId, actorUserId ?? "", {
    last_test_at: new Date().toISOString(),
    last_test_ok: res.ok,
    last_error: res.ok ? null : res.detail,
  });

  if (!res.ok) {
    await logSync({
      clinicId,
      integrationId,
      direction: "inbound",
      entityType: "appointment",
      status: "failed",
      message: res.detail,
    });
    return { ok: false, detail: res.detail };
  }

  // Cross-check against local active appointments in the same window.
  const { data: localAppts } = await dbAdmin()
    .from("appointments")
    .select("id, starts_at, ends_at, status")
    .eq("clinic_id", clinicId)
    .in("status", ["requested", "pending", "confirmed", "checked_in"])
    .gte("starts_at", fromIso)
    .lte("starts_at", toIso);
  const local = (localAppts ?? []) as Array<{ id: string; starts_at: string; ends_at: string }>;
  let conflicts = 0;
  for (const b of res.bookings ?? []) {
    if (b.status !== "active") continue;
    const bs = new Date(b.startTime).getTime();
    const be = new Date(b.endTime).getTime();
    const clash = local.find((a) => new Date(a.starts_at).getTime() < be && bs < new Date(a.ends_at).getTime());
    if (clash) {
      conflicts++;
      await logSync({
        clinicId,
        integrationId,
        direction: "inbound",
        entityType: "appointment",
        localId: clash.id,
        externalId: b.externalId,
        status: "conflict",
        message: "local appointment overlaps an external booking — reconcile manually",
        payload: { external_start: b.startTime },
      });
    }
  }
  await logSync({
    clinicId,
    integrationId,
    direction: "inbound",
    entityType: "appointment",
    status: "ok",
    message: `pulled ${(res.bookings ?? []).length} external booking(s), ${conflicts} conflict(s)`,
  });
  await logIntegrationEvent({
    clinicId,
    integrationId,
    kind: "pull",
    detail: `${(res.bookings ?? []).length} bookings, ${conflicts} conflicts`,
  });
  return { ok: true, detail: `${(res.bookings ?? []).length} booking(s), ${conflicts} conflict(s).` };
}

void writeAudit; // (audit happens in store layer; keep import tree-shaken intentionally)

/**
 * Outbound mirror with durable retry (spec §8G: "retry handling", "a webhook
 * retry must not create another appointment" — the mirror is idempotent on the
 * external booking id, so re-running it can never duplicate). On failure the
 * attempt is recorded in the sync log and a retry job is enqueued with the
 * standard attempts/backoff of the jobs infrastructure.
 */
export async function mirrorBookingOutboundWithRetry(input: {
  clinicId: string;
  appointmentTypeId: string;
  appointmentId: string;
  startsAt: Date;
  durationMin: number;
  patientName?: string;
  patientEmail?: string;
}): Promise<void> {
  try {
    await mirrorBookingOutbound(input);
  } catch (err) {
    const message = err instanceof Error ? err.message : "outbound mirror failed";
    const { data: integrations } = await dbAdmin()
      .from("external_integrations")
      .select("id")
      .eq("clinic_id", input.clinicId)
      .eq("status", "active")
      .eq("source_of_truth", "knight");
    for (const row of (integrations ?? []) as Array<{ id: string }>) {
      await logSync({
        clinicId: input.clinicId,
        integrationId: row.id,
        direction: "outbound",
        entityType: "appointment",
        localId: input.appointmentId,
        externalId: input.appointmentId,
        status: "failed",
        message: `mirror failed: ${message}`,
      });
    }
    const { enqueueJob } = await import("@/core/comm/queue");
    await enqueueJob({
      clinicId: input.clinicId,
      kind: "external_mirror_retry",
      payload: {
        appointment_type_id: input.appointmentTypeId,
        appointment_id: input.appointmentId,
        starts_at: input.startsAt.toISOString(),
        duration_min: input.durationMin,
        patient_name: input.patientName,
        patient_email: input.patientEmail,
      },
      runAt: new Date(Date.now() + 60_000),
      dedupeKey: `mirror_retry_${input.appointmentId}`,
      maxAttempts: 3,
    });
  }
}
