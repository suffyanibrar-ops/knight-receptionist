/**
 * Reference connector: SANDBOX — a fully local scheduling system that
 * implements the complete adapter contract WITHOUT contacting any external
 * service. It exists so clinics and tests can exercise the whole sync
 * machinery (mappings, webhook verification, conflict re-checks, sync logs)
 * before wiring a real vendor. It never claims to be a live external system:
 * every screen shows it as "Sandbox (local reference)".
 *
 * Its "external calendar" lives in the integration's config (bookings array).
 * Webhooks use the same HMAC scheme as Calendly so the verification path is
 * exercised for real.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  ExternalAdapter,
  ExternalBooking,
  ExternalEventTypeInfo,
  ExternalWebhookEvent,
} from "./types";

interface SandboxBooking extends ExternalBooking {
  /** Internal marker so tests can assert round-trips. */
  origin: "api" | "webhook" | "seed";
}

function sandboxBookings(config: Record<string, unknown>): SandboxBooking[] {
  const raw = config["sandbox_bookings"];
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (b): b is SandboxBooking =>
      !!b &&
      typeof b === "object" &&
      typeof (b as SandboxBooking).externalId === "string" &&
      typeof (b as SandboxBooking).startTime === "string",
  );
}

export const sandboxAdapter: ExternalAdapter = {
  id: "sandbox",
  label: "Sandbox (local reference)",
  docsUrl: "https://github.com/knight-receptionist/docs/external-connectors#sandbox",
  capabilities: { canCreateBooking: true, canPullBookings: true, webhooks: true },
  credentialFields: [
    {
      key: "signing_key",
      label: "Webhook signing key",
      secret: true,
      help: "Any 32+ character secret. Sandbox webhooks sign with HMAC-SHA256 exactly like Calendly.",
    },
  ],
  configFields: [
    {
      key: "sandbox_note",
      label: "Note",
      secret: false,
      help: "Local reference connector — no external system is contacted.",
    },
  ],

  async testConnection() {
    // Honest by design: the sandbox is always "available" but NEVER shown as
    // a live vendor — the UI labels it as a local reference.
    return { ok: true, detail: "Sandbox connector ready (no external system contacted)." };
  },

  async bootstrap() {
    return { sandbox_note: "Local reference connector — no external system contacted." };
  },

  async listEventTypes(_creds, config) {
    const seeded = config["sandbox_event_types"];
    const eventTypes: ExternalEventTypeInfo[] = Array.isArray(seeded)
      ? (seeded as ExternalEventTypeInfo[])
      : [
          { externalId: "sandbox-consult", name: "Consultation (sandbox)", durationMin: 30, active: true },
          { externalId: "sandbox-followup", name: "Follow-up (sandbox)", durationMin: 20, active: true },
        ];
    return { ok: true, detail: `${eventTypes.length} sandbox event types.`, eventTypes };
  },

  async listBookings(_creds, config, opts) {
    const from = new Date(opts.fromIso).getTime();
    const to = new Date(opts.toIso).getTime();
    const bookings = sandboxBookings(config).filter((b) => {
      const s = new Date(b.startTime).getTime();
      const e = new Date(b.endTime).getTime();
      return s < to && e > from;
    });
    return { ok: true, detail: `${bookings.length} sandbox booking(s) in window.`, bookings };
  },

  verifyWebhook(headers, rawBody, signingKey) {
    const header = headers["x-sandbox-signature"] ?? "";
    const parts = Object.fromEntries(
      header.split(",").map((kv) => kv.split("=") as [string, string]),
    );
    const t = parts["t"];
    const v1 = parts["v1"];
    if (!t || !v1) return false;
    // 180s tolerance — same as Calendly (replay protection).
    if (Math.abs(Date.now() / 1000 - Number(t)) > 180) return false;
    const expected = createHmac("sha256", signingKey).update(`${t}.${rawBody}`).digest("hex");
    const a = Buffer.from(expected);
    const b = Buffer.from(v1);
    return a.length === b.length && timingSafeEqual(a, b);
  },

  parseWebhookEvent(rawBody): ExternalWebhookEvent | null {
    try {
      const body = JSON.parse(rawBody) as {
        event?: string;
        booking?: {
          external_id?: string;
          start_time?: string;
          end_time?: string;
          status?: string;
          invitee_name?: string;
          invitee_email?: string;
        };
      };
      if (!body.event || !body.booking?.external_id) return null;
      if (!["sandbox.booking_created", "sandbox.booking_canceled"].includes(body.event)) return null;
      return {
        type: body.event,
        externalId: body.booking.external_id,
        booking: {
          externalId: body.booking.external_id,
          startTime: body.booking.start_time ?? "",
          endTime: body.booking.end_time ?? "",
          status: body.event === "sandbox.booking_canceled" ? "canceled" : "active",
          inviteeName: body.booking.invitee_name,
          inviteeEmail: body.booking.invitee_email,
        },
      };
    } catch {
      return null;
    }
  },
};

/** Helper used by the sync engine to push a booking into the sandbox calendar. */
export function sandboxUpsertBooking(
  config: Record<string, unknown>,
  booking: SandboxBooking,
): Record<string, unknown> {
  const bookings = sandboxBookings(config).filter((b) => b.externalId !== booking.externalId);
  bookings.push(booking);
  return { ...config, sandbox_bookings: bookings };
}

export function sandboxCancelBooking(
  config: Record<string, unknown>,
  externalId: string,
): Record<string, unknown> {
  const bookings = sandboxBookings(config).map((b) =>
    b.externalId === externalId ? { ...b, status: "canceled" as const } : b,
  );
  return { ...config, sandbox_bookings: bookings };
}
