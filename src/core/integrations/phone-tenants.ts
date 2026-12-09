/**
 * Tenant resolution by receiving phone number (shared by the Twilio SMS and
 * Voice webhooks — spec §5F: incoming calls/texts are associated with a
 * clinic and location through trusted, verified phone-number mappings and
 * provider information, never through an untrusted clinic ID).
 *
 * Search order:
 *   1. Location overrides (location_integration_credentials.twilio).
 *   2. Clinic credentials (clinic_integration_credentials.twilio).
 *   3. Location call routing numbers (location_settings.call_routing).
 *   4. Legacy integration_settings rows (pre-tenant-architecture data).
 *
 * authTokens carries every SERVER-ONLY candidate Twilio Auth Token that
 * belongs to the SAME clinic the dialed number routes to — Twilio signs
 * webhooks with the account Auth Token, so signature validation tries exactly
 * these and nothing else.
 */

import { sqlite } from "@/db/sqlite/connection";
import { dbAdmin } from "@/db/client";
import { getClinicCredential, getTenantSecrets, type TenantCredentialRow } from "@/core/integrations/tenant-store";
import type { ClinicRow } from "@/db/types";

export function digitsOnly(v: string): string {
  return (v ?? "").replace(/\D+/g, "");
}

/** Match by last 10 digits (US numbers) so formatting differences still route. */
export function phoneMatches(a: string, b: string): boolean {
  const da = digitsOnly(a);
  const dbb = digitsOnly(b);
  if (da.length < 7 || dbb.length < 7) return false;
  return da.endsWith(dbb.slice(-10)) || dbb.endsWith(da.slice(-10));
}

export interface TenantRoute {
  clinic: ClinicRow;
  locationId: string | null;
  authTokens: string[];
  via: "location_override" | "clinic_credential" | "location_routing" | "legacy";
}

export function tokensFromRow(row: TenantCredentialRow | null): string[] {
  if (!row) return [];
  const secrets = getTenantSecrets(row);
  const token = secrets?.auth_token?.trim();
  return token ? [token] : [];
}

/** Minimal raw-row → TenantCredentialRow mapping for the webhook lists. */
function rowFromRaw(raw: Record<string, unknown>): TenantCredentialRow | null {
  if (!raw?.id || !raw?.clinic_id || !raw?.provider) return null;
  let config: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(raw.config ?? "{}")) as unknown;
    if (parsed && typeof parsed === "object") config = parsed as Record<string, unknown>;
  } catch {
    config = {};
  }
  return {
    id: String(raw.id),
    clinic_id: String(raw.clinic_id),
    location_id: raw.location_id ? String(raw.location_id) : null,
    provider: String(raw.provider) as TenantCredentialRow["provider"],
    status: String(raw.status) as TenantCredentialRow["status"],
    config,
    secrets_encrypted: (raw.secrets_encrypted as string | null) ?? null,
    key_version: Number(raw.key_version ?? 0),
    config_version: Number(raw.config_version ?? 0),
    last_test_at: (raw.last_test_at as string | null) ?? null,
    last_test_ok: raw.last_test_ok == null ? null : Number(raw.last_test_ok),
    last_error: (raw.last_error as string | null) ?? null,
    last_changed_by: (raw.last_changed_by as string | null) ?? null,
    created_at: String(raw.created_at),
    updated_at: String(raw.updated_at),
  };
}

function sqliteListLocationTwilioOverrides(): TenantCredentialRow[] {
  try {
    return (sqlite()
      .prepare("SELECT * FROM location_integration_credentials WHERE provider = 'twilio'")
      .all() as unknown[])
      .map((r) => rowFromRaw(r as Record<string, unknown>))
      .filter((r): r is TenantCredentialRow => r !== null);
  } catch {
    return []; // table not migrated yet — routing falls through to clinic sources
  }
}

function sqliteListClinicTwilioCredentials(): TenantCredentialRow[] {
  try {
    return (sqlite()
      .prepare("SELECT * FROM clinic_integration_credentials WHERE provider = 'twilio'")
      .all() as unknown[])
      .map((r) => rowFromRaw(r as Record<string, unknown>))
      .filter((r): r is TenantCredentialRow => r !== null);
  } catch {
    return [];
  }
}

/** Resolve which tenant owns a receiving number (see module header for order). */
export async function clinicForToNumber(toNumber: string): Promise<TenantRoute | null> {
  const db = dbAdmin();

  // 1. Location-specific Twilio overrides.
  for (const row of sqliteListLocationTwilioOverrides()) {
    const from = typeof row.config.from_number === "string" ? row.config.from_number : "";
    if (from && phoneMatches(from, toNumber)) {
      const { data: clinic } = await db.from("clinics").select("*").eq("id", row.clinic_id).maybeSingle();
      if (clinic) {
        const clinicRow = getClinicCredential(row.clinic_id, "twilio");
        return {
          clinic: clinic as ClinicRow,
          locationId: row.location_id,
          authTokens: [...tokensFromRow(row), ...tokensFromRow(clinicRow)],
          via: "location_override",
        };
      }
    }
  }

  // 2. Clinic-level tenant credentials.
  for (const row of sqliteListClinicTwilioCredentials()) {
    const from = typeof row.config.from_number === "string" ? row.config.from_number : "";
    if (from && phoneMatches(from, toNumber)) {
      const { data: clinic } = await db.from("clinics").select("*").eq("id", row.clinic_id).maybeSingle();
      if (clinic) {
        return {
          clinic: clinic as ClinicRow,
          locationId: null,
          authTokens: tokensFromRow(row),
          via: "clinic_credential",
        };
      }
    }
  }

  // 3. Location call routing (multi-number clinics). The clinic's own
  //    credential row authenticates the webhook and powers the reply.
  const { data: settings } = await db
    .from("location_settings")
    .select("clinic_id, location_id, call_routing");
  for (const row of settings ?? []) {
    const routing = (row.call_routing ?? {}) as Record<string, unknown>;
    const inbound = typeof routing.inbound_number === "string" ? routing.inbound_number : "";
    if (inbound && phoneMatches(inbound, toNumber)) {
      const { data: clinic } = await db.from("clinics").select("*").eq("id", row.clinic_id).maybeSingle();
      if (clinic) {
        const clinicRow = getClinicCredential(String(row.clinic_id), "twilio");
        return {
          clinic: clinic as ClinicRow,
          locationId: String(row.location_id),
          authTokens: tokensFromRow(clinicRow),
          via: "location_routing",
        };
      }
    }
  }

  // 4. Legacy clinic integration_settings rows (pre-tenant-architecture data).
  const { data: integrations } = await db
    .from("integration_settings")
    .select("clinic_id, config")
    .eq("provider", "twilio");
  for (const row of integrations ?? []) {
    const config = (row.config ?? {}) as Record<string, unknown>;
    const from = typeof config.from_number === "string" ? config.from_number : "";
    if (from && phoneMatches(from, toNumber)) {
      const { data: clinic } = await db.from("clinics").select("*").eq("id", row.clinic_id).maybeSingle();
      if (clinic) {
        const clinicRow = getClinicCredential(String(row.clinic_id), "twilio");
        return {
          clinic: clinic as ClinicRow,
          locationId: null,
          authTokens: tokensFromRow(clinicRow),
          via: "legacy",
        };
      }
    }
  }
  return null;
}
