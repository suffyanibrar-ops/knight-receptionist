/**
 * Template persistence (server-only): seeding, retrieval and the safe
 * legacy-default migration. All pure content logic — the personalization
 * registry, defaults catalogue, display mapping, rendering, validation and
 * segment estimation — lives in ./template-content (client-safe) and is
 * re-exported here for server consumers.
 */
import { dbAdmin } from "@/db/client";
import type { MessageTemplateRow } from "@/db/row-types-phase4";
import { templateDefFor, TEMPLATE_DEFS } from "@/core/comm/template-content";

export * from "@/core/comm/template-content";

// ── Template persistence ─────────────────────────────────────────────────────

/**
 * Get the clinic's active template (customized row wins; otherwise seed the default).
 * Returns null when the template is disabled or unknown.
 */
export async function getTemplate(
  clinicId: string,
  key: string,
  channel: "email" | "sms",
): Promise<MessageTemplateRow | null> {
  const db = dbAdmin();
  const { data } = await db
    .from("message_templates")
    .select("*")
    .eq("clinic_id", clinicId)
    .eq("template_key", key)
    .eq("channel", channel)
    .maybeSingle();
  if (data) return (data as MessageTemplateRow).enabled ? (data as MessageTemplateRow) : null;

  const def = templateDefFor(key, channel);
  if (!def) return null;

  const { data: seeded } = await db
    .from("message_templates")
    .upsert(
      {
        clinic_id: clinicId,
        template_key: key,
        channel,
        subject: def.subject ?? null,
        body: def.body,
        enabled: true,
      },
      { onConflict: "clinic_id,template_key,channel", ignoreDuplicates: true },
    )
    .select()
    .maybeSingle();
  return (seeded as MessageTemplateRow | null) ?? null;
}

/** List all template rows for a clinic (seeding any missing defaults first). */
export async function listTemplates(clinicId: string): Promise<MessageTemplateRow[]> {
  const db = dbAdmin();
  // Seed missing defaults (idempotent).
  for (const def of TEMPLATE_DEFS) {
    await getTemplate(clinicId, def.key, def.channel);
  }
  const { data } = await db
    .from("message_templates")
    .select("*")
    .eq("clinic_id", clinicId)
    .order("template_key")
    .order("channel");
  const rows = (data ?? []) as MessageTemplateRow[];

  // One-time, safe baseline upgrade: rows that exactly match a legacy built-in
  // default move to the current default. Clinic customizations never match and
  // are never modified (spec §3.I). Audited as a system action (no actor).
  const upgraded = await migrateLegacyTemplateDefaults(clinicId, rows);
  if (upgraded.length > 0) {
    const { writeAudit } = await import("@/core/audit");
    await writeAudit({
      clinicId,
      actorUserId: null,
      action: "template.migrated_default",
      entityType: "message_template",
      entityId: null,
      metadata: { upgraded },
    });
    const { data: fresh } = await db
      .from("message_templates")
      .select("*")
      .eq("clinic_id", clinicId)
      .order("template_key")
      .order("channel");
    return (fresh ?? rows) as MessageTemplateRow[];
  }
  return rows;
}

// ── Legacy default migration (spec §3.I) ─────────────────────────────────────
//
// Templates whose content EXACTLY equals a legacy built-in default are safe to
// upgrade to the current default: they are platform baseline, not clinic
// customizations. Genuine clinic edits never match and are never touched.

const LEGACY_DEFAULTS: Record<string, Array<{ subject: string | null; body: string }>> = {
  "appointment_confirmation|email": [
    {
      subject: "Appointment confirmed — {{clinic_name}}",
      body: "Hi {{patient_name}},\n\nYour appointment at {{clinic_name}} is confirmed.\n\n  When:   {{starts_at}}\n  With:   {{provider_name}}\n  Where:  {{location_name}}\n\nNeed to confirm, cancel or check details? One tap, no phone call:\n{{manage_url}}\n\n— {{clinic_name}}",
    },
  ],
  "appointment_confirmation|sms": [
    { subject: null, body: "{{clinic_name}}: Appointment confirmed for {{starts_at}} with {{provider_name}}. Confirm or cancel here: {{manage_url}}" },
  ],
  "reminder_24h|email": [
    {
      subject: "Reminder: your appointment tomorrow — {{clinic_name}}",
      body: "Hi {{patient_name}},\n\nThis is a reminder of your appointment at {{clinic_name}}:\n\n  When:   {{starts_at}}\n  With:   {{provider_name}}\n  Where:  {{location_name}}\n\nPlease confirm you're coming (or cancel here if plans changed):\n{{manage_url}}\n\n— {{clinic_name}}",
    },
  ],
  "reminder_24h|sms": [
    { subject: null, body: "Reminder: {{clinic_name}} appt {{starts_at}} with {{provider_name}}. Confirm or cancel: {{manage_url}}" },
  ],
  "reminder_48h|sms": [
    { subject: null, body: "{{clinic_name}}: Heads up — appointment {{starts_at}} with {{provider_name}}. Confirm or reschedule: {{manage_url}}" },
  ],
  "cancellation|email": [
    {
      subject: "Appointment cancelled — {{clinic_name}}",
      body: "Hi {{patient_name}},\n\nYour appointment at {{clinic_name}} on {{starts_at}} has been cancelled.\n\nNeed a new time? Call us or book online — we're happy to find one that works.\n\n— {{clinic_name}}",
    },
    {
      subject: "Appointment cancelled — {{clinic_name}}",
      body: "Hi {{patient_name}},\n\nYour appointment at {{clinic_name}} on {{starts_at}} has been cancelled.\n\nIf this wasn't expected, call us and we'll get you rebooked.\n\n— {{clinic_name}}",
    },
  ],
  "missed_call|sms": [
    { subject: null, body: "Hi {{patient_name}}, sorry we missed your call at {{clinic_name}}. How can we help? Reply here or call back anytime." },
    // Seeded baseline variant (referenced clinic phone before it was provided).
    { subject: null, body: "{{clinic_name}}: Sorry we missed your call. Reply here or call us back at {{clinic_phone}} and we'll help right away." },
  ],
};

/**
 * Upgrade rows that exactly match a legacy default to the current default.
 * Returns the upgraded keys (for audit). Never touches modified templates.
 */
export async function migrateLegacyTemplateDefaults(
  clinicId: string,
  rows: MessageTemplateRow[],
): Promise<string[]> {
  const upgraded: string[] = [];
  for (const row of rows) {
    const legacyKey = `${row.template_key}|${row.channel}`;
    const legacyList = LEGACY_DEFAULTS[legacyKey];
    if (!legacyList) continue;
    const def = templateDefFor(row.template_key, row.channel);
    if (!def) continue;
    const matchesLegacy = legacyList.some(
      (l) => (l.subject ?? null) === (row.subject ?? null) && l.body === row.body,
    );
    const alreadyCurrent = (def.subject ?? null) === (row.subject ?? null) && def.body === row.body;
    if (!matchesLegacy || alreadyCurrent) continue;
    const { error } = await dbAdmin()
      .from("message_templates")
      .update({ subject: def.subject ?? null, body: def.body })
      .eq("id", row.id)
      .eq("clinic_id", clinicId);
    if (!error) upgraded.push(`${row.template_key}/${row.channel}`);
  }
  return upgraded;
}
