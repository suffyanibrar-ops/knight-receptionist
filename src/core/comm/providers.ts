/**
 * Communication provider abstraction, backed by TENANT-SPECIFIC credentials.
 *
 * HONESTY RULE: a driver only reports "sent" when a real vendor accepted the
 * message. With no credentials configured for the clinic we use the mock
 * driver in demo mode (clearly labeled in the message log, provider: "mock"),
 * and in production we FAIL the send with a clear "not configured" reason —
 * a message is never marked delivered when no vendor accepted it.
 *
 * CREDENTIAL RESOLUTION (tenant-specific architecture):
 *   1. resolveIntegrationCredentials(clinicId, locationId, provider) — the
 *      clinic's own credentials (location override → clinic credential). This
 *      is the ONLY path clinic traffic may take.
 *   2. resolvePlatformOperational(provider) — the platform's OWN operational
 *      lane (admin test emails, platform alerts). Clinic traffic NEVER falls
 *      back to it, and platform credentials are never charged to a clinic.
 *   3. mock — labeled test driver.
 *
 * There is NO environment-variable fallback for clinic sends.
 *
 * PHI ELIGIBILITY is enforced by the caller (queue deliver()) via
 * src/core/comm/classify.ts BEFORE this module is reached for real providers.
 */

import { resolveIntegrationCredentials } from "@/core/integrations/tenant-resolver";
import { setTenantRuntimeError } from "@/core/integrations/tenant-store";
import { resolveRuntime } from "@/core/integrations/registry";
import { redactSecrets } from "@/core/secrets/vault";
import { isDemoMode } from "@/lib/demo";
import { resendSend } from "@/core/integrations/providers/resend";
import { twilioCredsFrom, twilioSendSms } from "@/core/integrations/providers/twilio";
import { recordUsage, smsSegmentsFor } from "@/core/usage/service";

export interface SendInput {
  channel: "email" | "sms";
  to: string;
  subject?: string | null;
  body: string;
  /** Clinic-configured reply-to (email only; ignored for SMS). */
  replyTo?: string | null;
  /** Owning clinic. Clinic sends resolve the clinic's OWN credentials. */
  clinicId?: string | null;
  /** Owning location, when the operation is location-scoped (overrides apply). */
  locationId?: string | null;
}

export interface SendResult {
  ok: boolean;
  provider: "mock" | "smtp" | "twilio" | "resend";
  providerRef?: string;
  error?: string;
}

function envSet(name: string): boolean {
  const v = process.env[name]?.trim();
  return Boolean(v && v.length > 4 && !v.startsWith("your_") && !v.startsWith("REPLACE"));
}

function formatFrom(name: unknown, email: unknown): string {
  const e = typeof email === "string" ? email.trim() : "";
  const n = typeof name === "string" ? name.trim() : "";
  return n ? `${n} <${e}>` : e;
}

/**
 * The provider that would transport clinic traffic right now — used by the
 * eligibility check BEFORE a send. "mock" when the clinic has no usable
 * credential (the send itself then fails honestly instead of claiming delivery).
 */
export function effectiveProviderFor(
  channel: "email" | "sms",
  clinicId?: string | null,
  locationId?: string | null,
): "resend" | "twilio" | "mock" {
  if (clinicId) {
    const r = resolveIntegrationCredentials(clinicId, locationId ?? null, channel === "email" ? "resend" : "twilio");
    if (r.ok) return channel === "email" ? "resend" : "twilio";
    return "mock";
  }
  // Platform-operational lane (no clinic context): platform rows only.
  const rt = resolveRuntime(channel === "email" ? "resend" : "twilio");
  return rt.source === "none" ? "mock" : channel === "email" ? "resend" : "twilio";
}

/** Twilio BAA attestation flag for the clinic's OWN credential (PHI SMS gate). */
export function twilioBaaConfirmed(clinicId?: string | null, locationId?: string | null): boolean {
  if (clinicId) {
    const r = resolveIntegrationCredentials(clinicId, locationId ?? null, "twilio");
    return r.ok && r.config.hipaa_baa_confirmed === true;
  }
  const rt = resolveRuntime("twilio");
  return rt.config?.hipaa_baa_confirmed === true;
}

/** Email driver: Resend HTTP API using the clinic's OWN credentials. */
async function sendEmail(input: SendInput): Promise<SendResult> {
  if (!input.clinicId) {
    return { ok: false, provider: "mock", error: "Clinic context is required to send email — platform credentials are never used for clinic traffic." };
  }
  const resolved = resolveIntegrationCredentials(input.clinicId, input.locationId ?? null, "resend");
  if (resolved.ok && resolved.provider === "resend") {
    const apiKey = resolved.secrets.api_key ?? "";
    const from = formatFrom(resolved.config.from_name, resolved.config.from_email);
    const replyTo = typeof resolved.config.reply_to === "string" && resolved.config.reply_to ? resolved.config.reply_to : undefined;
    if (apiKey && from) {
      const result = await resendSend(apiKey, {
        from,
        to: input.to,
        subject: input.subject ?? undefined,
        text: input.body,
        replyTo: input.replyTo || replyTo,
      });
      if (!result.ok) {
        setTenantRuntimeError("clinic", { clinicId: input.clinicId, locationId: input.locationId ?? null, provider: "resend" }, result.error ?? "Resend send failed.");
        return { ok: false, provider: "resend", error: redactSecrets(result.error ?? "Resend send failed.") };
      }
      // Meter only REAL provider sends. Mock sends consume no vendor resources
      // and would pollute billing data. Usage is attributed to the clinic (and
      // location) whose credentials carried the message.
      recordUsage({
        clinicId: input.clinicId,
        locationId: input.locationId ?? null,
        provider: "resend",
        service: "email_sent",
        quantity: 1,
        unit: "email",
        refId: result.providerRef,
        metadata: { chars: input.body.length, credential_scope: resolved.scope },
      });
      return { ok: true, provider: "resend", providerRef: result.providerRef };
    }
  } else if (!resolved.ok && resolved.code === "undecryptable") {
    setTenantRuntimeError("clinic", { clinicId: input.clinicId, locationId: input.locationId ?? null, provider: "resend" }, resolved.error);
    return { ok: false, provider: "mock", error: resolved.error };
  }
  // Demo/preview deployments without clinic credentials keep the labeled mock
  // driver so the experience works end-to-end; production fails honestly so
  // the missing integration is visible and fixable instead of silently faked.
  if (isDemoMode()) {
    return { ok: true, provider: "mock", providerRef: `mock-email-${Date.now()}` };
  }
  return {
    ok: false,
    provider: "mock",
    error: "Email is not configured for this clinic (no active Resend credential). Configure credentials in Platform admin → Clinics → Integrations.",
  };
}

/** SMS driver: Twilio REST using the clinic's OWN credentials. */
async function sendSms(input: SendInput): Promise<SendResult> {
  if (!input.clinicId) {
    return { ok: false, provider: "mock", error: "Clinic context is required to send SMS — platform credentials are never used for clinic traffic." };
  }
  const resolved = resolveIntegrationCredentials(input.clinicId, input.locationId ?? null, "twilio");
  if (resolved.ok && resolved.provider === "twilio") {
    const creds = twilioCredsFrom(resolved.config, resolved.secrets);
    const from = typeof resolved.config.from_number === "string" ? resolved.config.from_number : "";
    const mss = typeof resolved.config.messaging_service_sid === "string" && resolved.config.messaging_service_sid ? resolved.config.messaging_service_sid : undefined;
    if (creds && (from || mss)) {
      const result = await twilioSendSms(creds, { to: input.to, from, body: input.body, messagingServiceSid: mss });
      if (!result.ok) {
        setTenantRuntimeError("clinic", { clinicId: input.clinicId, locationId: input.locationId ?? null, provider: "twilio" }, result.error ?? "Twilio send failed.");
        return { ok: false, provider: "twilio", error: redactSecrets(result.error ?? "Twilio send failed.") };
      }
      // Meter REAL Twilio sends by segment (GSM-7 vs UCS-2 math in
      // smsSegmentsFor — matches Twilio's own billing approximation).
      recordUsage({
        clinicId: input.clinicId,
        locationId: input.locationId ?? null,
        provider: "twilio",
        service: "sms_sent",
        quantity: smsSegmentsFor(input.body),
        unit: "segment",
        refId: result.providerRef,
        metadata: { chars: input.body.length, credential_scope: resolved.scope },
      });
      return { ok: true, provider: "twilio", providerRef: result.providerRef };
    }
  } else if (!resolved.ok && resolved.code === "undecryptable") {
    setTenantRuntimeError("clinic", { clinicId: input.clinicId, locationId: input.locationId ?? null, provider: "twilio" }, resolved.error);
    return { ok: false, provider: "mock", error: resolved.error };
  }
  if (isDemoMode()) {
    return { ok: true, provider: "mock", providerRef: `mock-sms-${Date.now()}` };
  }
  return {
    ok: false,
    provider: "mock",
    error: "SMS is not configured for this clinic (no active Twilio credential). Configure credentials in Platform admin → Clinics → Integrations.",
  };
}

export async function sendMessage(input: SendInput): Promise<SendResult> {
  return input.channel === "email" ? sendEmail(input) : sendSms(input);
}

/**
 * Honest channel status for the clinic integrations page — describes the
 * CLINIC's own credential state in plain language.
 */
export function commProviderStatus(clinicId?: string | null, locationId?: string | null): { email: string; sms: string } {
  const emailR = clinicId
    ? resolveIntegrationCredentials(clinicId, locationId ?? null, "resend")
    : ({ ok: false } as const);
  const smsR = clinicId
    ? resolveIntegrationCredentials(clinicId, locationId ?? null, "twilio")
    : ({ ok: false } as const);
  return {
    email: emailR.ok
      ? `Resend active (clinic credential, ${emailR.scope === "location" ? "location-specific" : "clinic-level"})`
      : "Mock driver (no Resend credential configured for this clinic)",
    sms: smsR.ok
      ? `Twilio active (clinic credential, ${smsR.scope === "location" ? "location-specific" : "clinic-level"})`
      : "Mock driver (no Twilio credential configured for this clinic)",
  };
}

/** Kept for legacy references: whether any SMTP env is set (never a provider). */
export function smtpEnvConfigured(): boolean {
  return envSet("SMTP_HOST") || envSet("SMTP_USER");
}
