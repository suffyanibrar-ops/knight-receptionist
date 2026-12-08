/**
 * Per-clinic external-integration store. Credentials live ONLY in the
 * AES-256-GCM vault envelope (same scheme as platform_integrations) — never
 * in config, never in API responses, never in logs. A connector only claims
 * "active" after testConnection succeeded against real credentials.
 */

import { dbAdmin } from "@/db/client";
import type { ExternalIntegrationRow } from "@/db/row-types-multilocation";
import { errors } from "@/lib/errors";
import { encryptSecret, decryptSecret, vaultReady } from "@/core/secrets/vault";
import { writeAudit } from "@/core/audit";
import { randomUUID } from "node:crypto";

interface SecretEnvelope {
  [field: string]: string;
}

export async function listIntegrations(clinicId: string): Promise<ExternalIntegrationRow[]> {
  const { data, error } = await dbAdmin()
    .from("external_integrations")
    .select("*")
    .eq("clinic_id", clinicId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as ExternalIntegrationRow[];
}

export async function getIntegration(clinicId: string, id: string): Promise<ExternalIntegrationRow> {
  const { data, error } = await dbAdmin()
    .from("external_integrations")
    .select("*")
    .eq("id", id)
    .eq("clinic_id", clinicId)
    .single();
  if (error || !data) throw errors.notFound("integration");
  return data as ExternalIntegrationRow;
}

export async function getIntegrationById(id: string): Promise<ExternalIntegrationRow | null> {
  const { data } = await dbAdmin().from("external_integrations").select("*").eq("id", id).maybeSingle();
  return (data as ExternalIntegrationRow | null) ?? null;
}

export async function createIntegration(clinicId: string, connector: string): Promise<ExternalIntegrationRow> {
  const db = dbAdmin();
  const existing = await db
    .from("external_integrations")
    .select("*")
    .eq("clinic_id", clinicId)
    .eq("connector", connector)
    .maybeSingle();
  if (existing.data) return existing.data as ExternalIntegrationRow;
  const { data, error } = await db
    .from("external_integrations")
    .insert({ clinic_id: clinicId, connector })
    .select()
    .single();
  if (error || !data) throw errors.internal();
  await writeAudit({
    clinicId,
    actorUserId: null,
    action: "external_integration.created",
    entityType: "external_integration",
    entityId: (data as ExternalIntegrationRow).id,
    metadata: { connector },
  });
  return data as ExternalIntegrationRow;
}

/** Persist credentials (write-only) + safe config, then re-test. */
export async function saveCredentials(
  clinicId: string,
  id: string,
  actorUserId: string,
  secrets: Record<string, string>,
  configPatch: Record<string, unknown>,
): Promise<ExternalIntegrationRow> {
  if (!vaultReady()) {
    throw errors.internal();
  }
  const cur = await getIntegration(clinicId, id);
  const db = dbAdmin();
  const mergedConfig = { ...(cur.config ?? {}), ...configPatch };
  const envelope: SecretEnvelope = {};
  for (const [k, v] of Object.entries(secrets)) {
    if (typeof v === "string" && v.trim().length > 0) envelope[k] = v.trim();
  }
  const hasNewSecrets = Object.keys(envelope).length > 0;
  const encrypted = hasNewSecrets
    ? encryptSecret(JSON.stringify(envelope))
    : (cur.secrets_encrypted ?? null);
  const { data, error } = await db
    .from("external_integrations")
    .update({
      config: mergedConfig,
      secrets_encrypted: encrypted,
      // New credentials always reset to not_configured until a test passes.
      status: hasNewSecrets ? "not_configured" : cur.status,
      last_test_ok: hasNewSecrets ? null : cur.last_test_ok,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("clinic_id", clinicId)
    .select()
    .single();
  if (error || !data) throw errors.internal();

  await writeAudit({
    clinicId,
    actorUserId,
    action: "external_integration.credentials_saved",
    entityType: "external_integration",
    entityId: id,
    metadata: { fields: Object.keys(envelope) },
  });
  return data as ExternalIntegrationRow;
}

export async function updateIntegrationStatus(
  clinicId: string,
  id: string,
  actorUserId: string,
  patch: {
    status?: ExternalIntegrationRow["status"];
    last_test_at?: string;
    last_test_ok?: boolean;
    last_error?: string | null;
    sync_mode?: "manual" | "auto";
    source_of_truth?: "knight" | "external";
    config?: Record<string, unknown>;
  },
): Promise<ExternalIntegrationRow> {
  const db = dbAdmin();
  const cur = await getIntegration(clinicId, id);
  const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) {
      if (k === "config") {
        upd.config = { ...(cur.config ?? {}), ...(v as Record<string, unknown>) };
      } else {
        upd[k] = v;
      }
    }
  }
  const { data, error } = await db
    .from("external_integrations")
    .update(upd)
    .eq("id", id)
    .eq("clinic_id", clinicId)
    .select()
    .single();
  if (error || !data) throw errors.internal();
  await writeAudit({
    clinicId,
    actorUserId,
    action: "external_integration.updated",
    entityType: "external_integration",
    entityId: id,
    metadata: { fields: Object.keys(upd).filter((k2) => k2 !== "updated_at") },
  });
  return data as ExternalIntegrationRow;
}

/** Decrypt credentials — SERVER ONLY, never serialized to any UI boundary. */
export function readSecrets(integration: ExternalIntegrationRow): Record<string, string> {
  if (!integration.secrets_encrypted) return {};
  try {
    const raw = decryptSecret(integration.secrets_encrypted);
    const parsed = JSON.parse(raw) as SecretEnvelope;
    return parsed;
  } catch {
    return {};
  }
}

/* ── Mappings ────────────────────────────────────────────────────────────── */

export interface MappingInput {
  clinicId: string;
  integrationId: string;
  entityType: "appointment_type" | "provider" | "location";
  localId: string;
  externalId: string;
}

export async function upsertMapping(input: MappingInput): Promise<void> {
  const db = dbAdmin();
  const existing = await db
    .from("external_entity_mappings")
    .select("id")
    .eq("integration_id", input.integrationId)
    .eq("entity_type", input.entityType)
    .eq("local_id", input.localId)
    .maybeSingle();
  const now = new Date().toISOString();
  if (existing.data) {
    await db
      .from("external_entity_mappings")
      .update({ external_id: input.externalId, last_synced_at: now })
      .eq("id", (existing.data as { id: string }).id);
  } else {
    await db.from("external_entity_mappings").insert({
      clinic_id: input.clinicId,
      integration_id: input.integrationId,
      entity_type: input.entityType,
      local_id: input.localId,
      external_id: input.externalId,
      last_synced_at: now,
      created_at: now,
    });
  }
  await writeAudit({
    clinicId: input.clinicId,
    actorUserId: null,
    action: "external_integration.mapping_saved",
    entityType: "external_entity_mapping",
    entityId: input.integrationId,
    metadata: { entity_type: input.entityType, external_id: input.externalId },
  });
}

export async function deleteMapping(clinicId: string, mappingId: string): Promise<void> {
  const db = dbAdmin();
  const cur = await db
    .from("external_entity_mappings")
    .select("id")
    .eq("id", mappingId)
    .eq("clinic_id", clinicId)
    .single();
  if (cur.error || !cur.data) throw errors.notFound("mapping");
  await db.from("external_entity_mappings").delete().eq("id", mappingId);
}

export async function listMappings(integrationId: string) {
  const { data, error } = await dbAdmin()
    .from("external_entity_mappings")
    .select("*")
    .eq("integration_id", integrationId)
    .order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []) as Array<{
    id: string;
    entity_type: string;
    local_id: string;
    external_id: string;
    last_synced_at: string | null;
  }>;
}

/** Local appointment-type id ↔ external type id for one integration. */
export async function appointmentTypeExternalId(
  integrationId: string,
  localTypeId: string,
): Promise<string | null> {
  const { data } = await dbAdmin()
    .from("external_entity_mappings")
    .select("external_id")
    .eq("integration_id", integrationId)
    .eq("entity_type", "appointment_type")
    .eq("local_id", localTypeId)
    .maybeSingle();
  return ((data as { external_id: string } | null)?.external_id) ?? null;
}

/* ── Logs & events (sanitized) ───────────────────────────────────────────── */

export async function logSync(entry: {
  clinicId: string;
  integrationId: string;
  direction: "inbound" | "outbound";
  entityType: string;
  localId?: string | null;
  externalId?: string | null;
  status: "ok" | "failed" | "conflict" | "skipped";
  message?: string;
  payload?: Record<string, unknown>;
}): Promise<void> {
  await dbAdmin().from("external_sync_log").insert({
    clinic_id: entry.clinicId,
    integration_id: entry.integrationId,
    direction: entry.direction,
    entity_type: entry.entityType,
    local_id: entry.localId ?? null,
    external_id: entry.externalId ?? null,
    status: entry.status,
    message: (entry.message ?? "").slice(0, 500),
    payload: entry.payload ?? {},
  });
}

export async function logIntegrationEvent(entry: {
  clinicId: string;
  integrationId: string;
  kind: string;
  detail?: string;
}): Promise<void> {
  await dbAdmin().from("external_integration_events").insert({
    clinic_id: entry.clinicId,
    integration_id: entry.integrationId,
    kind: entry.kind,
    detail: (entry.detail ?? "").slice(0, 500),
  });
}

export async function listSyncLog(integrationId: string, limit = 30) {
  const { data } = await dbAdmin()
    .from("external_sync_log")
    .select("*")
    .eq("integration_id", integrationId)
    .order("created_at", { ascending: false })
    .limit(limit);
  return (data ?? []) as Array<{
    id: string;
    direction: string;
    entity_type: string;
    local_id: string | null;
    external_id: string | null;
    status: string;
    message: string;
    created_at: string;
  }>;
}

export function newSyncId(): string {
  return randomUUID();
}
