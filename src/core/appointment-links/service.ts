/**
 * Patient self-service appointment links ("RSVP").
 *
 * Every appointment-facing message (confirmation, reminders) carries a
 * manage URL. Patients confirm or cancel their visit without calling the
 * front desk — the #1 lever clinics have for cutting phone traffic and
 * no-shows (research: automated two-way confirmations cut no-shows 20-75%).
 *
 * Tokens: 256-bit random, stored as SHA-256 hashes, reusable until they
 * expire (30 days after issue — a patient may confirm today and cancel next
 * week with the same link), and REVOKED the moment a newer link is issued
 * for the same appointment (old messages must not keep working forever).
 */

import { createHash, randomBytes } from "node:crypto";
import { dbAdmin } from "@/db/client";
import { env } from "@/lib/env";
import { nowIso } from "@/db/sqlite/query";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Issue a fresh manage token for an appointment. Any previous live token for
 * the same appointment is revoked immediately — only the newest link (in the
 * newest message) keeps working.
 */
export async function issueManageToken(
  clinicId: string,
  appointmentId: string,
  expiresAtIso?: string,
): Promise<string> {
  const db = dbAdmin();
  // Revoke older links for this appointment (best-effort — never blocks the new one).
  await db
    .from("appointment_access_tokens")
    .update({ used_at: nowIso() })
    .eq("appointment_id", appointmentId)
    .eq("purpose", "manage")
    .is("used_at", null);
  const token = randomBytes(32).toString("base64url");
  const fallbackExpiry = new Date(Date.now() + 30 * 86400000).toISOString();
  await db.from("appointment_access_tokens").insert({
    clinic_id: clinicId,
    appointment_id: appointmentId,
    token_hash: sha256(token),
    purpose: "manage",
    expires_at: expiresAtIso ?? fallbackExpiry,
    created_at: nowIso(),
  });
  return token;
}

export interface ResolvedManageToken {
  clinic_id: string;
  appointment_id: string;
}

/** Resolve a raw token to its appointment, or null when invalid/expired/used. */
export async function resolveManageToken(token: string): Promise<ResolvedManageToken | null> {
  if (!token || token.length > 128) return null;
  const db = dbAdmin();
  const { data: rows } = await db
    .from("appointment_access_tokens")
    .select("*")
    .eq("token_hash", sha256(token))
    .eq("purpose", "manage")
    .limit(1);
  const row = (rows ?? [])[0] as
    | { clinic_id: string; appointment_id: string; expires_at: string; used_at: string | null }
    | undefined;
  if (!row) return null;
  if (row.used_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  return { clinic_id: row.clinic_id, appointment_id: row.appointment_id };
}

/** Build the absolute manage URL for an appointment token. */
export function manageUrl(token: string): string {
  return `${env.appUrl}/rsvp/${token}`;
}

/** Convenience: issue and return the full URL. */
export async function issueManageUrl(clinicId: string, appointmentId: string): Promise<string> {
  const token = await issueManageToken(clinicId, appointmentId);
  return manageUrl(token);
}
