import { z } from "zod";
import { createHash } from "crypto";
import type { ClinicRow } from "@/db/types";
import { errors } from "@/lib/errors";
import {
  bookAppointment,
  getAvailability,
  getAppointment,
  listAppointments,
  rescheduleAppointment,
  transitionAppointment,
  todayInClinic,
} from "@/core/scheduling/service";
import { withBookingIdempotency } from "@/core/scheduling/idempotency";
import { addDaysToDateString } from "@/core/scheduling/tz";
import { callRoutingDirectory } from "@/core/locations/service";
import { createPatient, findDuplicateCandidates, searchPatients } from "@/core/patients/service";
import { dbAdmin } from "@/db/client";

/**
 * Tool-calling API for the AI receptionist (and the test simulator).
 * Every tool: zod-validated, tenant-scoped, delegates to the same services
 * the staff UI uses — the scheduling engine stays the single source of truth.
 */

export interface ToolContext {
  clinic: ClinicRow;
  actorUserId: string | null;
  /** Marks AI-initiated rows (appointments.source='ai', followups.source='ai'). */
  origin: "ai" | "test";
  /**
   * Location this call is routed to (resolved from the inbound number by the
   * voice webhook). When set, location-less tool inputs default to it.
   */
  locationId?: string | null;
  /**
   * Voice-provider call id (e.g. Retell call_id) when the tool runs inside a
   * live call — used for call-event attribution and booking idempotency.
   */
  callExternalId?: string | null;
}

export interface ToolDef<TSchema extends z.ZodTypeAny> {
  name: string;
  description: string;
  schema: TSchema;
  handler: (input: z.infer<TSchema>, ctx: ToolContext) => Promise<unknown>;
}

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD.");
const uuid = z.string().uuid();

/* ── Schemas ─────────────────────────────────────────── */

const slotsSchema = z.object({
  date_from: dateStr,
  date_to: dateStr,
  appointment_type_id: uuid,
  provider_id: uuid.optional(),
  location_id: uuid.optional(),
});

const bookSchema = z.object({
  patient_id: uuid,
  provider_id: uuid,
  location_id: uuid.optional(),
  appointment_type_id: uuid,
  starts_at: z.string().datetime(),
  reason: z.string().max(500).optional(),
});

const findPatientSchema = z.object({
  query: z.string().trim().min(2, "Enter at least 2 characters.").max(120),
});

const createPatientSchema = z.object({
  first_name: z.string().trim().min(1).max(80),
  last_name: z.string().trim().min(1).max(80),
  phone: z.string().trim().min(7).max(30),
  email: z.string().trim().max(120).optional(),
});

const getApptSchema = z.object({ appointment_id: uuid });

const rescheduleSchema = z.object({
  appointment_id: uuid,
  new_starts_at: z.string().datetime(),
  reason: z.string().max(500).optional(),
});

const cancelSchema = z.object({
  appointment_id: uuid,
  reason: z.string().max(500).optional(),
});

const followupSchema = z.object({
  title: z.string().trim().min(1).max(200),
  notes: z.string().trim().max(2000).default(""),
  due_at: z.string().datetime().optional(),
  patient_id: uuid.optional(),
});

const transferSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  target: z.enum(["front_desk", "provider", "voicemail"]).default("front_desk"),
  location_id: uuid.optional(),
});

const infoSchema = z.object({ topic: z.enum(["clinic", "providers", "locations", "appointment_types"]).default("clinic") });

/** Earliest slot across every location (multi-location clinics). */
const earliestSchema = z.object({
  appointment_type_id: uuid,
  /** Search this many days ahead (default 7, max 14). */
  days: z.number().int().min(1).max(14).default(7),
  location_ids: z.array(uuid).max(10).optional(),
});

/* ── Helpers ─────────────────────────────────────────────── */

function mask(phone: string): string {
  const d = phone.replace(/\D/g, "");
  return d.length >= 4 ? `(***) ***-${d.slice(-4)}` : phone;
}

/* ── Registry ────────────────────────────────────────────── */

export const TOOLS = {
  get_available_slots: {
    name: "get_available_slots",
    description:
      "Bookable slots for an appointment type over a date range. Defaults to the call's location when known; pass location_id to check another one.",
    schema: slotsSchema,
    handler: async (input, ctx) => {
      const slots = await getAvailability({
        clinic: ctx.clinic,
        dateFrom: input.date_from,
        dateTo: input.date_to,
        appointmentTypeId: input.appointment_type_id,
        providerId: input.provider_id ?? null,
        locationId: input.location_id ?? ctx.locationId ?? null,
      });
      // Cap payload — agents should narrow the range rather than dump a quarter.
      const capped = slots.slice(0, 100);
      return {
        count: slots.length,
        truncated: slots.length > capped.length,
        location_id: input.location_id ?? ctx.locationId ?? null,
        slots: capped.map((s) => ({ starts_at: s.startsAt.toISOString(), provider_id: s.providerId })),
      };
    },
  } satisfies ToolDef<typeof slotsSchema>,

  find_earliest_appointment: {
    name: "find_earliest_appointment",
    description:
      "Find the earliest bookable slots for a visit type across this clinic's locations. Returns the first openings in date order.",
    schema: earliestSchema,
    handler: async (input, ctx) => {
      const db = dbAdmin();
      const { data: locs } = await db
        .from("locations")
        .select("id, name")
        .eq("clinic_id", ctx.clinic.id)
        .eq("active", true)
        .order("name");
      let locations = (locs ?? []) as Array<{ id: string; name: string }>;
      if (input.location_ids?.length) {
        const wanted = new Set(input.location_ids);
        locations = locations.filter((l) => wanted.has(l.id));
      }
      if (locations.length === 0) return { count: 0, openings: [] };

      const today = todayInClinic(ctx.clinic);
      const dateFrom = today;
      // 14-day engine cap keeps this fast even across many locations.
      const dateTo = addDaysToDateString(dateFrom, input.days);

      const perLocation = await Promise.all(
        locations.map(async (loc) => {
          try {
            const slots = await getAvailability({
              clinic: ctx.clinic,
              dateFrom,
              dateTo,
              appointmentTypeId: input.appointment_type_id,
              providerId: null,
              locationId: loc.id,
            });
            return { location: loc, slots };
          } catch {
            return { location: loc, slots: [] };
          }
        }),
      );

      const openings = perLocation
        .flatMap(({ location, slots }) =>
          slots.slice(0, 5).map((s) => ({
            starts_at: s.startsAt.toISOString(),
            location_id: location.id,
            location_name: location.name,
            provider_id: s.providerId,
          })),
        )
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
        .slice(0, 10);
      return {
        searched_from: dateFrom,
        searched_to: dateTo,
        count: openings.length,
        openings,
      };
    },
  } satisfies ToolDef<typeof earliestSchema>,

  book_appointment: {
    name: "book_appointment",
    description:
      "Transactionally book an appointment. Fails with SLOT_TAKEN / rule codes on conflict. Location defaults to the call's location.",
    schema: bookSchema,
    handler: async (input, ctx) => {
      const locationId = input.location_id ?? ctx.locationId ?? null;
      if (!locationId) {
        throw errors.validation("location_id is required when the call has no location context.");
      }
      // External connector conflict protection: delegated types re-check the
      // external calendar first (fail closed when unreachable).
      const { data: typeRow } = await dbAdmin()
        .from("appointment_types")
        .select("duration_min")
        .eq("id", input.appointment_type_id)
        .eq("clinic_id", ctx.clinic.id)
        .single();
      const durationMin = (typeRow as { duration_min?: number } | null)?.duration_min ?? 30;
      const { assertExternalAvailability } = await import("@/core/external/sync");
      await assertExternalAvailability({
        clinicId: ctx.clinic.id,
        appointmentTypeId: input.appointment_type_id,
        startsAt: new Date(input.starts_at),
        durationMin,
      });
      const result = await withBookingIdempotency({
        clinicId: ctx.clinic.id,
        endpoint: "appointments.ai_book",
        // Voice providers may retry the same tool call; a retry inside one call
        // must never create a second appointment. Key is call-scoped AND
        // args-scoped so distinct bookings in one call never collide.
        key: ctx.callExternalId
          ? `ai:${ctx.callExternalId}:${createHash("sha256").update(JSON.stringify([input.patient_id, input.provider_id, locationId, input.appointment_type_id, input.starts_at])).digest("hex")}`
          : null,
        execute: () =>
          bookAppointment({
            clinicId: ctx.clinic.id,
            providerId: input.provider_id,
            locationId,
            appointmentTypeId: input.appointment_type_id,
            patientId: input.patient_id,
            startsAt: new Date(input.starts_at),
            source: ctx.origin === "test" ? "demo" : "ai",
            createdBy: ctx.actorUserId,
            reason: input.reason ?? "",
          }),
      });
      return result.result;
    },
  } satisfies ToolDef<typeof bookSchema>,

  find_patient: {
    name: "find_patient",
    description: "Search patients by name or phone. Returns masked phone numbers.",
    schema: findPatientSchema,
    handler: async (input, ctx) => {
      const rows = await searchPatients(ctx.clinic.id, input.query, 10);
      return {
        patients: rows.map((p) => ({
          id: p.id,
          first_name: p.first_name,
          last_name: p.last_name,
          phone_masked: mask(p.phone),
          status: p.status,
        })),
      };
    },
  } satisfies ToolDef<typeof findPatientSchema>,

  create_patient: {
    name: "create_patient",
    description: "Create a patient (duplicate check runs first — confirm with the caller before retrying).",
    schema: createPatientSchema,
    handler: async (input, ctx) => {
      const dupes = await findDuplicateCandidates(
        ctx.clinic.id,
        input.first_name,
        input.last_name,
        input.phone,
      );
      if (dupes.length > 0) {
        return {
          needs_confirmation: true,
          message: "Possible existing patient found — confirm before creating a duplicate.",
          candidates: dupes.slice(0, 3).map((d) => ({
            id: d.id,
            name: `${d.first_name} ${d.last_name}`,
            phone_masked: mask(d.phone),
          })),
        };
      }
      const patient = await createPatient({
        clinicId: ctx.clinic.id,
        firstName: input.first_name,
        lastName: input.last_name,
        phone: input.phone,
        email: input.email,
        source: "ai",
        createdBy: ctx.actorUserId,
        acknowledgeDuplicates: false,
      });
      return { patient_id: patient.id, created: true };
    },
  } satisfies ToolDef<typeof createPatientSchema>,

  get_appointment: {
    name: "get_appointment",
    description: "Fetch one appointment with patient/provider/type details.",
    schema: getApptSchema,
    handler: async (input, ctx) => {
      const a = await getAppointment(ctx.clinic.id, input.appointment_id);
      return a;
    },
  } satisfies ToolDef<typeof getApptSchema>,

  list_appointments: {
    name: "list_appointments",
    description: "Appointments starting in an ISO time window (optionally filtered by provider).",
    schema: z.object({
      from: z.string().datetime(),
      to: z.string().datetime(),
      provider_id: uuid.optional(),
    }),
    handler: async (input, ctx) => {
      const rows = await listAppointments({
        clinicId: ctx.clinic.id,
        from: new Date(input.from),
        to: new Date(input.to),
        providerId: input.provider_id ?? null,
      });
      return { count: rows.length, appointments: rows.slice(0, 100) };
    },
  } satisfies ToolDef<z.ZodObject<{ from: z.ZodString; to: z.ZodString; provider_id: z.ZodOptional<z.ZodString> }>>,

  reschedule_appointment: {
    name: "reschedule_appointment",
    description: "Move an appointment to a new start time (revalidates availability transactionally).",
    schema: rescheduleSchema,
    handler: async (input, ctx) => {
      return rescheduleAppointment({
        clinicId: ctx.clinic.id,
        appointmentId: input.appointment_id,
        newStartsAt: new Date(input.new_starts_at),
        actorType: ctx.origin === "test" ? "staff" : "ai",
        actorUserId: ctx.actorUserId,
        reason: input.reason ?? "Rescheduled by AI receptionist",
      });
    },
  } satisfies ToolDef<typeof rescheduleSchema>,

  cancel_appointment: {
    name: "cancel_appointment",
    description: "Cancel an appointment (status → cancelled, slot freed, event logged).",
    schema: cancelSchema,
    handler: async (input, ctx) => {
      return transitionAppointment({
        clinicId: ctx.clinic.id,
        appointmentId: input.appointment_id,
        to: "cancelled",
        reason: input.reason ?? "Cancelled by AI receptionist",
        actorUserId: ctx.actorUserId,
      });
    },
  } satisfies ToolDef<typeof cancelSchema>,

  create_followup: {
    name: "create_followup",
    description: "Create a follow-up task for staff (callback requests, owed actions).",
    schema: followupSchema,
    handler: async (input, ctx) => {
      const { data, error } = await dbAdmin()
        .from("followup_tasks")
        .insert({
          clinic_id: ctx.clinic.id,
          title: input.title,
          notes: input.notes,
          due_at: input.due_at ?? null,
          patient_id: input.patient_id ?? null,
          source: ctx.origin === "test" ? "staff" : "ai",
          created_by: ctx.actorUserId,
        })
        .select()
        .single();
      if (error || !data) throw errors.internal();
      return { followup_id: data.id, status: "open" };
    },
  } satisfies ToolDef<typeof followupSchema>,

  transfer_call: {
    name: "transfer_call",
    description:
      "Hand the call to a human / voicemail. Resolves the right number for this call's location; returns what the caller should reach.",
    schema: transferSchema,
    handler: async (input, ctx) => {
      const cfg = await dbAdmin()
        .from("ai_configs")
        .select("rules")
        .eq("clinic_id", ctx.clinic.id)
        .eq("status", "published")
        .order("version", { ascending: false })
        .limit(1)
        .maybeSingle();
      const rules = (cfg.data?.rules ?? {}) as { transfer_number?: string };

      // Location-specific transfer target wins; falls back to the clinic rule.
      let transferNumber: string | null = rules.transfer_number || null;
      let locationName: string | null = null;
      const effectiveLocationId = input.location_id ?? ctx.locationId ?? null;
      if (effectiveLocationId) {
        const dir = await callRoutingDirectory(ctx.clinic.id);
        const entry = dir.find((e) => e.locationId === effectiveLocationId);
        if (entry) {
          locationName = entry.locationName;
          if (entry.transferNumber) transferNumber = entry.transferNumber;
        }
      }

      return {
        transferred: true,
        target: input.target,
        reason: input.reason,
        location: locationName,
        transfer_number: input.target === "voicemail" ? null : transferNumber,
        note:
          input.target === "voicemail"
            ? "Tell the caller their message will be taken."
            : `Warm transfer to ${transferNumber || "the front desk"} — announce the caller first.`,
      };
    },
  } satisfies ToolDef<typeof transferSchema>,

  get_clinic_info: {
    name: "get_clinic_info",
    description: "Clinic basics: hours, timezone, providers, locations, appointment types.",
    schema: infoSchema,
    handler: async (input, ctx) => {
      const db = dbAdmin();
      if (input.topic === "clinic") {
        const s = ctx.clinic.settings as Record<string, unknown> | null;
        return {
          name: ctx.clinic.name,
          timezone: ctx.clinic.timezone,
          hours: s?.hours ?? null,
          contact_phone: s?.contact_phone ?? null,
          contact_email: s?.contact_email ?? null,
          today: todayInClinic(ctx.clinic),
        };
      }
      const table =
        input.topic === "providers"
          ? "providers"
          : input.topic === "locations"
            ? "locations"
            : "appointment_types";
      if (input.topic === "locations") {
        // Rich location info: the AI may read hours/phones verbatim but never
        // invent them. Hours fall back to the clinic's when the location has
        // none of its own.
        const [locRes, settingsRes] = await Promise.all([
          db
            .from("locations")
            .select("id, name, address, phone, timezone, hours")
            .eq("clinic_id", ctx.clinic.id)
            .eq("active", true)
            .order("name"),
          db.from("location_settings").select("location_id, call_routing").eq("clinic_id", ctx.clinic.id),
        ]);
        const routingByLoc = new Map(
          ((settingsRes.data ?? []) as Array<{ location_id: string; call_routing: { inbound_number?: string } }>).map(
            (s) => [s.location_id, s.call_routing?.inbound_number ?? null],
          ),
        );
        const clinicHours = (ctx.clinic.settings as { hours?: unknown } | null)?.hours;
        const locations = ((locRes.data ?? []) as Array<{
          id: string;
          name: string;
          address: string;
          phone: string;
          timezone: string | null;
          hours: Record<string, { open: string; close: string } | null> | null;
        }>).map((l) => ({
          id: l.id,
          name: l.name,
          address: l.address,
          phone: l.phone || routingByLoc.get(l.id) || null,
          timezone: l.timezone || ctx.clinic.timezone,
          hours: l.hours && Object.keys(l.hours).length > 0 ? l.hours : (clinicHours ?? null),
        }));
        return { locations };
      }
      const { data } = await db
        .from(table)
        .select(
          table === "providers" ? "id, name, title, specialty" : "id, name, duration_min",
        )
        .eq("clinic_id", ctx.clinic.id)
        .eq("active", true)
        .order("name");
      return { [table]: data ?? [] };
    },
  } satisfies ToolDef<typeof infoSchema>,
} as const;

export type ToolName = keyof typeof TOOLS;

export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];

/** Validate + run one tool. Throws AppError (422/404/409) on bad input. */
export async function runTool(
  name: string,
  rawInput: unknown,
  ctx: ToolContext,
): Promise<{ tool: string; ok: true; result: unknown } | never> {
  const tool = (TOOLS as Record<string, { schema: z.ZodTypeAny; handler: (i: never, c: ToolContext) => Promise<unknown>; name: string }>)[name];
  if (!tool) throw errors.notFound("tool");
  const parsed = tool.schema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw errors.validation(parsed.error.issues[0]?.message ?? "Invalid tool input.");
  }
  const result = await tool.handler(parsed.data as never, ctx);
  return { tool: tool.name, ok: true, result };
}

/** Used by the simulator: run tools without HTTP, capturing outcomes. */
export async function runToolSafe(
  name: string,
  rawInput: unknown,
  ctx: ToolContext,
): Promise<{ name: string; ok: boolean; detail: string }> {
  try {
    const out = await runTool(name, rawInput, ctx);
    const detail = JSON.stringify(out.result).slice(0, 400);
    return { name, ok: true, detail };
  } catch (err) {
    return { name, ok: false, detail: err instanceof Error ? err.message : "failed" };
  }
}
