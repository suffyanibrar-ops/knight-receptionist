/**
 * Calendly connector — real implementation against the documented REST API v2.
 *
 * Verified against developer.calendly.com (December 2026):
 * - Auth: `Authorization: Bearer <Personal Access Token>` (users/me, event
 *   types, scheduled events, webhook subscriptions).
 * - Webhooks: `Calendly-Webhook-Signature: t=<unix>,v1=<hex>`; expected value
 *   = HMAC-SHA256(signingKey, "<t>.<rawBody>"), hex-encoded, 180s tolerance.
 * - A webhook subscription returns the signing key once at creation time —
 *   the clinic pastes the CURRENT organization's signing key into the vault.
 *
 * What this connector honestly CANNOT do: create bookings via API (Calendly
 * exposes no public invitee-creation endpoint). So with Calendly connected,
 * Knight mirrors inbound bookings and re-checks availability, but does not
 * push new bookings out — capabilities.canCreateBooking = false.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  ExternalAdapter,
  ExternalBooking,
  ExternalEventTypeInfo,
  ExternalWebhookEvent,
} from "./types";

const API_BASE = "https://api.calendly.com";

interface CalendlyUserResp {
  resource?: { uri?: string; organization?: string; name?: string };
}

interface CalendlyEventType {
  uri: string;
  name: string;
  active: boolean;
  duration?: number;
}

interface CalendlyScheduledEvent {
  uri: string;
  name?: string;
  status: string;
  start_time: string;
  end_time: string;
  event_type?: string;
  location?: { type?: string; join_url?: string; phone?: string } | string | null;
  event_memberships?: Array<{ user: string; status: string }>;
}

function headers(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function calendlyGet(
  token: string,
  path: string,
  params?: Record<string, string>,
): Promise<{ ok: boolean; status: number; body: unknown; detail: string }> {
  const url = new URL(path, API_BASE);
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v) url.searchParams.set(k, v);
  }
  try {
    const res = await fetch(url, { headers: headers(token), signal: AbortSignal.timeout(12_000) });
    const body: unknown = await res.json().catch(() => null);
    return {
      ok: res.ok,
      status: res.status,
      body,
      detail: res.ok ? "ok" : `Calendly API ${res.status}`,
    };
  } catch (err) {
    return { ok: false, status: 0, body: null, detail: err instanceof Error ? err.message : "network error" };
  }
}

function extractUuid(uri: string): string {
  return uri.split("/").pop() ?? uri;
}

export const calendlyAdapter: ExternalAdapter = {
  id: "calendly",
  label: "Calendly",
  docsUrl: "https://developer.calendly.com/api-docs/index",
  capabilities: { canCreateBooking: false, canPullBookings: true, webhooks: true },
  credentialFields: [
    {
      key: "personal_access_token",
      label: "Personal Access Token",
      secret: true,
      placeholder: "Calendly → Integrations → API & Webhooks → Generate new token",
    },
    {
      key: "webhook_signing_key",
      label: "Webhook signing key",
      secret: true,
      help: "Shown when you create the webhook subscription in Calendly — paste it here for signature verification.",
    },
  ],
  configFields: [
    {
      key: "organization_uri",
      label: "Organization URI",
      secret: false,
      help: "Filled automatically from the connection test (users/me).",
    },
    {
      key: "user_uri",
      label: "User URI",
      secret: false,
      help: "Filled automatically from the connection test.",
    },
  ],

  async testConnection(creds) {
    const token = creds.personal_access_token?.trim();
    if (!token) return { ok: false, detail: "Personal access token is required." };
    const res = await calendlyGet(token, "/users/me");
    if (!res.ok || !(res.body as CalendlyUserResp)?.resource?.uri) {
      return { ok: false, detail: `Calendly rejected the token: ${res.detail}` };
    }
    const user = (res.body as CalendlyUserResp).resource!;
    return {
      ok: true,
      detail: `Connected to Calendly as ${user.name ?? user.uri}.`,
    };
  },

  async bootstrap(creds) {
    const token = creds.personal_access_token?.trim() ?? "";
    const res = await calendlyGet(token, "/users/me");
    const user = (res.body as CalendlyUserResp | null)?.resource;
    if (!user?.uri) return {};
    return {
      user_uri: user.uri,
      organization_uri: user.organization ?? "",
    };
  },

  async listEventTypes(creds, config) {
    const token = creds.personal_access_token?.trim();
    if (!token) return { ok: false, detail: "Missing credentials." };
    const orgUri = typeof config["organization_uri"] === "string" ? config["organization_uri"] : "";
    const res = await calendlyGet(token, "/event_types", orgUri ? { organization: orgUri } : undefined);
    if (!res.ok) return { ok: false, detail: `Could not list event types: ${res.detail}` };
    const collection = ((res.body as { collection?: CalendlyEventType[] }).collection ?? []) as CalendlyEventType[];
    const eventTypes: ExternalEventTypeInfo[] = collection.map((t) => ({
      externalId: extractUuid(t.uri),
      name: t.name,
      durationMin: t.duration ?? null,
      active: Boolean(t.active),
    }));
    return { ok: true, detail: `${eventTypes.length} event type(s).`, eventTypes };
  },

  async listBookings(creds, config, opts) {
    const token = creds.personal_access_token?.trim();
    if (!token) return { ok: false, detail: "Missing credentials." };
    const userUri = typeof config["user_uri"] === "string" ? config["user_uri"] : "";
    const res = await calendlyGet(token, "/scheduled_events", {
      ...(userUri ? { user: userUri } : {}),
      min_start_time: opts.fromIso,
      max_start_time: opts.toIso,
      status: "active",
      sort: "start_time:asc",
      count: "100",
    });
    if (!res.ok) return { ok: false, detail: `Could not list bookings: ${res.detail}` };
    const collection = ((res.body as { collection?: CalendlyScheduledEvent[] }).collection ?? []) as CalendlyScheduledEvent[];
    const bookings: ExternalBooking[] = collection.map((e) => ({
      externalId: extractUuid(e.uri),
      startTime: e.start_time,
      endTime: e.end_time,
      status: e.status === "canceled" ? "canceled" : "active",
      inviteeName: e.name ?? undefined,
    }));
    return { ok: true, detail: `${bookings.length} booking(s) in window.`, bookings };
  },

  verifyWebhook(headers, rawBody, signingKey) {
    const header = headers["calendly-webhook-signature"] ?? "";
    const parts = Object.fromEntries(
      header.split(",").map((kv) => kv.trim().split("=") as [string, string]),
    );
    const t = parts["t"];
    const v1 = parts["v1"];
    if (!t || !v1) return false;
    if (Math.abs(Date.now() / 1000 - Number(t)) > 180) return false; // replay window
    const expected = createHmac("sha256", signingKey).update(`${t}.${rawBody}`).digest("hex");
    const a = Buffer.from(expected);
    const b = Buffer.from(v1);
    return a.length === b.length && timingSafeEqual(a, b);
  },

  parseWebhookEvent(rawBody): ExternalWebhookEvent | null {
    try {
      const body = JSON.parse(rawBody) as {
        event?: string;
        payload?: {
          scheduled_event?: CalendlyScheduledEvent;
          email?: string;
          name?: string;
        };
      };
      const se = body.payload?.scheduled_event;
      if (!body.event || !se?.uri || !se.start_time) return null;
      if (!["invitee.created", "invitee.canceled"].includes(body.event)) return null;
      return {
        type: body.event,
        externalId: extractUuid(se.uri),
        booking: {
          externalId: extractUuid(se.uri),
          startTime: se.start_time,
          endTime: se.end_time,
          status: body.event === "invitee.canceled" || se.status === "canceled" ? "canceled" : "active",
          inviteeName: body.payload?.name,
          inviteeEmail: body.payload?.email,
        },
      };
    } catch {
      return null;
    }
  },
};
