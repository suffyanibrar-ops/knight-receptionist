import { z } from "zod";
import { dbAdmin } from "@/db/client";
import { errors } from "@/lib/errors";
import { writeAudit } from "@/core/audit";
import type { AiConfigRow, AiRules } from "@/db/row-types";
import type { ClinicRow } from "@/db/types";
import { mockVoice } from "@/core/voice/mock";
import { retellVoice } from "@/core/voice/retell";
import type { VoiceDriver } from "@/core/voice/types";

/** Rules schema — pure, unit-tested. */
export const aiRulesSchema = z.object({
  escalation: z.enum(["transfer_front_desk", "voicemail", "callback_task"]).default("transfer_front_desk"),
  transfer_number: z.string().trim().max(30).default(""),
  after_hours: z.enum(["voicemail", "message_taker", "disabled"]).default("voicemail"),
  allow_new_patients: z.boolean().default(true),
  allow_rescheduling: z.boolean().default(true),
  max_booking_horizon_days: z.number().int().min(1).max(365).default(90),
  instructions: z.string().trim().max(4000).default(""),
});

export const aiConfigSchema = z.object({
  agent_name: z.string().trim().min(1, "Enter an agent name.").max(120),
  greeting: z.string().trim().min(10, "Greeting must be at least 10 characters.").max(600),
  voice_provider: z.enum(["mock", "retell"]),
  voice_id: z.string().trim().min(1).max(120),
  rules: aiRulesSchema,
});

export type AiConfigInput = z.infer<typeof aiConfigSchema>;

/** Never silently publish a mock agent when a clinic selected the live Retell provider. */
export function driverFor(provider: "mock" | "retell"): VoiceDriver {
  if (provider === "mock") return mockVoice;
  if (!retellVoice.isConfigured()) {
    throw new Error("Retell is selected but RETELL_API_KEY is not configured. Configure the key or explicitly select Mock for testing.");
  }
  return retellVoice;
}

/** Merge rules into the prompt the voice provider receives. */
export function buildAgentPrompt(
  config: {
    agent_name: string;
    greeting: string;
    rules: AiRules;
    clinicName: string;
    timezone: string;
  },
  locations?: Array<{
    name: string;
    address: string;
    phone: string;
    timezone: string;
    hours: unknown;
  }>,
): string {
  const r = config.rules;
  const multiLocation = (locations?.length ?? 0) > 1;
  const locationLines =
    multiLocation && locations
      ? [
          "",
          "Multi-location rules:",
          `- This clinic has ${locations.length} locations. Ask the caller WHICH location they want when it matters (booking, hours, directions) unless the call is already routed to one.`,
          "- Read location names, addresses, phone numbers and hours ONLY from the get_clinic_info tool. Never invent or guess them.",
          "- When checking availability or booking, pass the agreed location_id. If the caller asks for the earliest appointment anywhere, use find_earliest_appointment.",
          "- Location list:",
          ...locations.map(
            (l) =>
              `  · ${l.name} — ${l.address || "address not set"} — ${l.phone || "phone not set"} (${l.timezone})`,
          ),
        ]
      : [];

  return [
    `You are the AI receptionist for ${config.clinicName} (timezone ${config.timezone}).`,
    `Greeting: "${config.greeting}"`,
    "",
    "Booking rules:",
    `- New patient bookings: ${r.allow_new_patients ? "allowed" : "not allowed"}.`,
    `- Rescheduling: ${r.allow_rescheduling ? "allowed" : "not allowed"}.`,
    `- Booking horizon: at most ${r.max_booking_horizon_days ?? 90} days ahead.`,
    "- Only offer times the availability tool returns. Never invent openings.",
    "- Collect patient name and phone before booking; confirm date, time and provider back.",
    "",
    `Escalation: ${r.escalation === "transfer_front_desk" ? `transfer to ${r.transfer_number || "the front desk"}` : r.escalation === "voicemail" ? "take a voicemail message" : "offer a callback task"}.`,
    `After hours: ${r.after_hours === "voicemail" ? "take a voicemail" : r.after_hours === "message_taker" ? "answer questions and take messages, no booking" : "state that the clinic is closed"}.`,
    ...locationLines,
    r.instructions ? `\nAdditional instructions:\n${r.instructions}` : "",
    "",
    "You are a demonstration build — never claim to be a doctor or give medical advice.",
    "Emergencies and urgent clinical concerns: never diagnose, never triage severity, never book instead of helping. If a caller describes a medical emergency (chest pain, breathing trouble, heavy bleeding, allergic reaction, injury, or similar), tell them to hang up and call emergency services immediately, then use transfer_call so staff are alerted. For urgent clinical questions you cannot answer, transfer to staff instead of answering.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Active locations for prompt building (light projection only). */
async function locationsForPrompt(clinicId: string): Promise<
  Array<{ name: string; address: string; phone: string; timezone: string; hours: unknown }>
> {
  const { data } = await dbAdmin()
    .from("locations")
    .select("name, address, phone, timezone, hours")
    .eq("clinic_id", clinicId)
    .eq("active", true)
    .order("name");
  return ((data ?? []) as Array<{
    name: string;
    address: string;
    phone: string;
    timezone: string | null;
    hours: unknown;
  }>).map((l) => ({ ...l, timezone: l.timezone || "clinic default" }));
}

export async function getLatestConfig(
  clinicId: string,
  status: AiConfigRow["status"],
): Promise<AiConfigRow | null> {
  const { data } = await dbAdmin()
    .from("ai_configs")
    .select("*")
    .eq("clinic_id", clinicId)
    .eq("status", status)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as AiConfigRow | null) ?? null;
}

export async function listVersions(clinicId: string): Promise<AiConfigRow[]> {
  const { data } = await dbAdmin()
    .from("ai_configs")
    .select("*")
    .eq("clinic_id", clinicId)
    .order("version", { ascending: false })
    .limit(20);
  return (data ?? []) as AiConfigRow[];
}

/** Create-or-update the single draft row for the clinic (version unchanged). */
export async function saveDraft(
  clinic: ClinicRow,
  actorUserId: string,
  input: AiConfigInput,
): Promise<AiConfigRow> {
  const db = dbAdmin();
  const existing = await getLatestConfig(clinic.id, "draft");
  const rules = aiRulesSchema.parse(input.rules);

  if (existing) {
    const { data, error } = await db
      .from("ai_configs")
      .update({
        agent_name: input.agent_name,
        greeting: input.greeting,
        voice_provider: input.voice_provider,
        voice_id: input.voice_id,
        rules,
      })
      .eq("id", existing.id)
      .eq("clinic_id", clinic.id)
      .select()
      .single();
    if (error || !data) throw errors.internal();
    await writeAudit({
      clinicId: clinic.id,
      actorUserId,
      action: "ai_config.draft_saved",
      entityType: "ai_config",
      entityId: data.id,
      metadata: { version: data.version },
    });
    return data as AiConfigRow;
  }

  const nextVersion =
    (await maxVersion(clinic.id)) + 1;
  const { data, error } = await db
    .from("ai_configs")
    .insert({
      clinic_id: clinic.id,
      status: "draft",
      version: nextVersion,
      agent_name: input.agent_name,
      greeting: input.greeting,
      voice_provider: input.voice_provider,
      voice_id: input.voice_id,
      rules,
      created_by: actorUserId,
    })
    .select()
    .single();
  if (error || !data) throw errors.internal();
  await writeAudit({
    clinicId: clinic.id,
    actorUserId,
    action: "ai_config.draft_created",
    entityType: "ai_config",
    entityId: data.id,
    metadata: { version: nextVersion },
  });
  return data as AiConfigRow;
}

async function maxVersion(clinicId: string): Promise<number> {
  const { data } = await dbAdmin()
    .from("ai_configs")
    .select("version")
    .eq("clinic_id", clinicId)
    .order("version", { ascending: false })
    .limit(1);
  return (data?.[0]?.version as number | undefined) ?? 0;
}

/**
 * Publish: validate → push to the voice driver → flip statuses atomically
 * (current published → archived, draft → published). One transaction's worth
 * of intent; the vendor push happens first so we never publish a config the
 * driver rejected.
 */
export async function publishConfig(
  clinic: ClinicRow,
  actorUserId: string,
  webhookUrl?: string,
): Promise<AiConfigRow> {
  const db = dbAdmin();
  const draft = await getLatestConfig(clinic.id, "draft");
  if (!draft) throw errors.notFound("draft config");

  const rules = aiRulesSchema.parse(draft.rules);
  const prompt = buildAgentPrompt(
    {
      agent_name: draft.agent_name,
      greeting: draft.greeting,
      rules,
      clinicName: clinic.name,
      timezone: clinic.timezone,
    },
    await locationsForPrompt(clinic.id),
  );

  const driver = driverFor(draft.voice_provider);
  const pushed = await driver.pushAgent({
    clinicId: clinic.id,
    agentName: draft.agent_name,
    greeting: draft.greeting,
    voiceId: draft.voice_id,
    prompt,
    webhookUrl,
  });

  // Archive the previously published row (if any), publish the draft.
  const { error: archErr } = await db
    .from("ai_configs")
    .update({ status: "archived" })
    .eq("clinic_id", clinic.id)
    .eq("status", "published");
  if (archErr) throw errors.internal();

  const { data, error } = await db
    .from("ai_configs")
    .update({
      status: "published",
      published_at: new Date().toISOString(),
      published_by: actorUserId,
      retell_agent_id: pushed.agentId,
      retell_llm_id: pushed.llmId,
    })
    .eq("id", draft.id)
    .select()
    .single();
  if (error || !data) throw errors.internal();

  await writeAudit({
    clinicId: clinic.id,
    actorUserId,
    action: "ai_config.published",
    entityType: "ai_config",
    entityId: data.id,
    metadata: { version: data.version, driver: pushed.driver, live: pushed.live },
  });
  return data as AiConfigRow;
}

/**
 * Rollback: re-publish an older archived version as a NEW version row
 * (history is append-only — nothing is destroyed).
 */
export async function rollbackToVersion(
  clinic: ClinicRow,
  actorUserId: string,
  version: number,
): Promise<AiConfigRow> {
  const db = dbAdmin();
  const target = await db
    .from("ai_configs")
    .select("*")
    .eq("clinic_id", clinic.id)
    .eq("version", version)
    .maybeSingle();
  if (target.error || !target.data) throw errors.notFound("config version");
  const source = target.data as AiConfigRow;
  if (source.status === "published") return source; // already current

  const nextVersion = (await maxVersion(clinic.id)) + 1;
  const driver = driverFor(source.voice_provider);
  const prompt = buildAgentPrompt(
    {
      agent_name: source.agent_name,
      greeting: source.greeting,
      rules: aiRulesSchema.parse(source.rules),
      clinicName: clinic.name,
      timezone: clinic.timezone,
    },
    await locationsForPrompt(clinic.id),
  );
  const pushed = await driver.pushAgent({
    clinicId: clinic.id,
    agentName: source.agent_name,
    greeting: source.greeting,
    voiceId: source.voice_id,
    prompt,
  });

  await db
    .from("ai_configs")
    .update({ status: "archived" })
    .eq("clinic_id", clinic.id)
    .eq("status", "published");

  const { data, error } = await db
    .from("ai_configs")
    .insert({
      clinic_id: clinic.id,
      status: "published",
      version: nextVersion,
      agent_name: source.agent_name,
      greeting: source.greeting,
      voice_provider: source.voice_provider,
      voice_id: source.voice_id,
      voice_settings: source.voice_settings,
      rules: source.rules,
      retell_agent_id: pushed.agentId,
      retell_llm_id: pushed.llmId,
      published_at: new Date().toISOString(),
      published_by: actorUserId,
      created_by: actorUserId,
    })
    .select()
    .single();
  if (error || !data) throw errors.internal();

  await writeAudit({
    clinicId: clinic.id,
    actorUserId,
    action: "ai_config.rolled_back",
    entityType: "ai_config",
    entityId: data.id,
    metadata: { from_version: version, new_version: nextVersion },
  });
  return data as AiConfigRow;
}
