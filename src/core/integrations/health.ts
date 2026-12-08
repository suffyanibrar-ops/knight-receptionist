/**
 * Integration health + safe connection tests + UI view assembly.
 *
 * Connection tests are READ-ONLY provider calls (account/models/wallet/
 * domains). They never send messages, place calls, or incur charges.
 * Test results are recorded (sanitized) and drive the honest status shown in
 * the admin panel — a provider is "Connected" ONLY after a passing test.
 */

import { sqlite } from "@/db/sqlite/connection";
import { nowIso } from "@/db/sqlite/query";
import { vaultStatus } from "@/core/secrets/vault";
import { recordUsage, type UsageProvider } from "@/core/usage/service";
import { PROVIDER_META, PROVIDERS, type IntegrationView, type ProviderId } from "./types";
import { getIntegrationRow, getStoredSecrets, recordTest, secretFingerprints } from "./store";
import { envFallbackPresent, resolveRuntime } from "./registry";
import { twilioCredsFrom, twilioTestConnection } from "./providers/twilio";
import { deepseekTestConnection } from "./providers/deepseek";
import { fishAudioTestConnection } from "./providers/fishaudio";
import { resendTestConnection } from "./providers/resend";

export interface ProviderHealth {
  provider: ProviderId;
  status: string;
  source: "admin panel (encrypted)" | "environment variables" | "not configured";
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastError: string | null;
  missing: string[];
}

export interface IntegrationHealthSnapshot {
  vault: { ready: boolean; problem: string | null };
  providers: ProviderHealth[];
}

/** Aggregate, secret-free health snapshot for the admin dashboard. */
export function integrationHealth(): IntegrationHealthSnapshot {
  const vault = vaultStatus();
  const providers: ProviderHealth[] = PROVIDERS.map((p) => {
    const row = getIntegrationRow(p);
    const missing = missingConfigFields(p);
    let source: ProviderHealth["source"] = "not configured";
    if (row?.secrets_encrypted) source = "admin panel (encrypted)";
    else if (envFallbackPresent(p)) source = "environment variables";
    return {
      provider: p,
      status: row?.status ?? "not_configured",
      source,
      lastTestAt: row?.last_test_at ?? null,
      lastTestOk: row?.last_test_ok == null ? null : Number(row.last_test_ok) === 1,
      lastError: row?.last_error ?? null,
      missing,
    };
  });
  return { vault, providers };
}

/** Which required fields are missing for this provider (safe names only). */
export function missingConfigFields(provider: ProviderId): string[] {
  const row = getIntegrationRow(provider);
  const secrets = row?.secrets_encrypted ? getStoredSecrets(provider) : null;
  const missing: string[] = [];
  const req: Record<ProviderId, [string, string][]> = {
    twilio: [["account_sid", "Account SID"], ["api_key_secret", "API key secret"], ["from_number", "Default number"]],
    deepseek: [["api_key", "API key"]],
    fishaudio: [["api_key", "API key"]],
    resend: [["api_key", "API key"], ["from_email", "Sender email"]],
  };
  for (const [field, label] of req[provider]) {
    const inSecrets = secrets && typeof secrets[field] === "string" && secrets[field].length > 0;
    const inPlain = row?.config && typeof row.config[field] === "string" && (row.config[field] as string).length > 0;
    const inEnv = envFallbackPresent(provider);
    if (!inSecrets && !inPlain && !inEnv) missing.push(label);
  }
  return missing;
}

export interface SafeTestResult {
  ok: boolean;
  error?: string;
  detail?: string;
  /** Where the credentials used for this test came from. */
  source: "vault" | "env" | "none";
}

/**
 * Run the SAFE (read-only) connection test for one provider using the best
 * available credentials. Records the result. Never sends anything.
 */
export async function runProviderTest(provider: ProviderId, adminId?: string | null): Promise<SafeTestResult> {
  const rt = resolveRuntime(provider, false); // test whatever is configured, even if not yet active
  if (rt.source === "none" || !rt.config || !rt.secrets) {
    const missing = missingConfigFields(provider);
    const detail = missing.length > 0 ? `Missing configuration: ${missing.join(", ")}.` : "No credentials stored.";
    recordTest(provider, false, detail, adminId);
    return { ok: false, error: detail, source: rt.source };
  }

  let result: SafeTestResult;
  try {
    switch (provider) {
      case "twilio": {
        const creds = twilioCredsFrom(rt.config, rt.secrets);
        if (!creds) {
          result = { ok: false, error: "Account SID missing — save the Twilio configuration again.", source: rt.source };
          break;
        }
        const test = await twilioTestConnection(creds);
        result = {
          ok: test.ok,
          error: test.error,
          detail: test.ok ? `Twilio account reachable${test.friendlyName ? ` (“${test.friendlyName}”)` : ""}.` : undefined,
          source: rt.source,
        };
        break;
      }
      case "deepseek": {
        const key = rt.secrets.api_key ?? "";
        const test = await deepseekTestConnection(key);
        result = {
          ok: test.ok,
          error: test.error,
          detail: test.ok ? `DeepSeek reachable — ${(test.models ?? []).length} model(s) visible.` : undefined,
          source: rt.source,
        };
        break;
      }
      case "fishaudio": {
        const key = rt.secrets.api_key ?? "";
        const test = await fishAudioTestConnection(key);
        result = {
          ok: test.ok,
          error: test.error,
          detail: test.ok ? "Fish Audio reachable (wallet readable)." : undefined,
          source: rt.source,
        };
        break;
      }
      case "resend": {
        const key = rt.secrets.api_key ?? "";
        const test = await resendTestConnection(key);
        const verified = (test.domains ?? []).filter((d) => d.status === "verified");
        result = {
          ok: test.ok,
          error: test.error,
          detail: test.ok
            ? verified.length > 0
              ? `Resend reachable — verified domain: ${verified.map((d) => d.name).join(", ")}.`
              : "Resend reachable — but no verified sending domain yet; add one in the Resend dashboard before sending."
            : undefined,
          source: rt.source,
        };
        break;
      }
      default:
        result = { ok: false, error: "Unknown provider.", source: rt.source };
    }
  } catch (err) {
    result = { ok: false, error: err instanceof Error ? err.message : "Connection test failed.", source: rt.source };
  }

  recordTest(provider, result.ok, result.error, adminId ?? null);
  // Meter platform-level connection tests (spec Part K). clinic_id stays
  // NULL — a connection test is a platform operation, never a clinic charge.
  if (result.ok) {
    recordUsage({
      clinicId: null,
      provider: (provider === "fishaudio" ? "fish_audio" : provider) as UsageProvider,
      service: "connection_test",
      quantity: 1,
      unit: "request",
    });
  }
  return result;
}

/** "Test all integrations" — sequential safe tests (no sends, no calls, no charges). */
export async function testAllIntegrations(adminId: string): Promise<{ provider: ProviderId; ok: boolean; error?: string; detail?: string }[]> {
  const out: { provider: ProviderId; ok: boolean; error?: string; detail?: string }[] = [];
  for (const p of PROVIDERS) {
    const r = await runProviderTest(p, adminId);
    out.push({ provider: p, ok: r.ok, error: r.error, detail: r.detail });
  }
  return out;
}

/**
 * Assemble the secret-free view the admin UI renders. Fingerprints appear as
 * `••••••••••ABCD`; no secret value or ciphertext is ever included.
 */
export function buildIntegrationView(provider: ProviderId): IntegrationView {
  const meta = PROVIDER_META[provider];
  const row = getIntegrationRow(provider);
  const vault = vaultStatus();
  const fps = secretFingerprints(provider);
  const cfg = (row?.config ?? {}) as Record<string, unknown>;

  const fields = fieldSpec(provider).map((f) => {
    if (f.kind === "secret") {
      const configured = Boolean(fps[f.key]) || envFallbackPresent(provider);
      return { ...f, configured };
    }
    const v = cfg[f.key];
    const configured = f.kind === "toggle" ? typeof v === "boolean" : typeof v === "string" && v.length > 0;
    return { ...f, configured };
  });
  const safeConfig: Record<string, string | boolean | null> = {};
  for (const f of fields) {
    if (f.kind === "secret") {
      safeConfig[f.key] = fps[f.key] ?? null;
    } else if (f.kind === "toggle") {
      safeConfig[f.key] = typeof cfg[f.key] === "boolean" ? (cfg[f.key] as boolean) : false;
    } else {
      const v = cfg[f.key];
      safeConfig[f.key] = typeof v === "string" ? v : null;
    }
  }

  const storedAny = Boolean(row?.secrets_encrypted);
  const complete = missingConfigFields(provider).length === 0;
  const source: IntegrationView["source"] = storedAny
    ? "admin panel (encrypted)"
    : envFallbackPresent(provider)
      ? "environment variables"
      : "not configured";

  return {
    provider,
    meta,
    status: row?.status ?? "not_configured",
    safeConfig,
    fields,
    configComplete: complete,
    lastTestAt: row?.last_test_at ?? null,
    lastTestOk: row?.last_test_ok == null ? null : Number(row.last_test_ok) === 1,
    lastError: row?.last_error ?? null,
    configVersion: row?.config_version ?? 0,
    updatedAt: row?.updated_at ?? null,
    source,
    vaultProblem: vault.problem,
  };
}

/** Form field specs per provider (label/kind/hints for the setup guide). */
export function fieldSpec(provider: ProviderId): IntegrationView["fields"] {
  switch (provider) {
    case "twilio":
      return [
        { key: "account_sid", label: "Account SID", kind: "text", configured: false, hint: "From the Twilio console dashboard (AC…)." },
        { key: "api_key_sid", label: "API Key SID (recommended)", kind: "text", configured: false, hint: "Scoped key (SK…) — preferred over the main auth token." },
        { key: "api_key_secret", label: "API Key Secret", kind: "secret", configured: false, hint: "Stored encrypted; leave blank to keep the saved value." },
        { key: "auth_token", label: "Auth Token (fallback)", kind: "secret", configured: false, hint: "Only when not using an API key. Leave blank to keep the saved value." },
        { key: "from_number", label: "Default caller / SMS number", kind: "text", configured: false, hint: "Your purchased Twilio number, e.g. +15551234567." },
        { key: "messaging_service_sid", label: "Messaging Service SID (optional)", kind: "text", configured: false, hint: "Use a Messaging Service instead of a raw sender number." },
        { key: "hipaa_baa_confirmed", label: "HIPAA BAA in place", kind: "toggle", configured: false, hint: "Confirm your Twilio BAA covers this deployment — required before patient SMS sends live." },
      ];
    case "deepseek":
      return [
        { key: "api_key", label: "API key", kind: "secret", configured: false, hint: "From the DeepSeek platform. Stored encrypted; leave blank to keep the saved value." },
        { key: "model", label: "Model", kind: "select", options: ["deepseek-chat", "deepseek-reasoner"], configured: false, hint: "deepseek-chat is the fast default; deepseek-reasoner thinks longer for complex dialogues." },
      ];
    case "fishaudio":
      return [
        { key: "api_key", label: "API key", kind: "secret", configured: false, hint: "From fish.audio (Dashboard → API keys). Stored encrypted; leave blank to keep the saved value." },
        { key: "voice_id", label: "Voice model ID (optional)", kind: "text", configured: false, hint: "reference_id of the voice to use; empty = provider default." },
        { key: "audio_format", label: "Audio format", kind: "select", options: ["mp3", "wav", "opus"], configured: false, hint: "mp3 is the telephony-safe default." },
      ];
    case "resend":
      return [
        { key: "api_key", label: "API key", kind: "secret", configured: false, hint: "Restricted sending key (re_…) scoped to your verified domain. Stored encrypted; leave blank to keep the saved value." },
        { key: "from_email", label: "Sender email", kind: "text", configured: false, hint: "On a domain verified in Resend, e.g. no-reply@clinic.example." },
        { key: "from_name", label: "Sender name", kind: "text", configured: false, hint: "Shown to recipients, e.g. Knight Reception AI." },
        { key: "reply_to", label: "Reply-to (optional)", kind: "text", configured: false, hint: "Where replies land." },
        { key: "test_recipient", label: "Test recipient (optional)", kind: "text", configured: false, hint: "Used by the safe “send test email” action." },
      ];
  }
}

/** Mark configured flags on a freshly built view (used after view assembly). */
export function pruneIntegrationHousekeeping(): void {
  const now = nowIso();
  try {
    sqlite().prepare("DELETE FROM clinic_recipient_tokens WHERE expires_at <= ?").run(now);
  } catch {
    // housekeeping must never break a request
  }
}
