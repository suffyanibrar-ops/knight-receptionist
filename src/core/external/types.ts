/**
 * External scheduling connector contract — the adapter architecture.
 *
 * Every external system (Calendly, Cal.com, clinic APIs, practice-management
 * platforms) gets an adapter implementing this interface. The sync engine
 * (./sync.ts) speaks ONLY to this interface — adding a connector never
 * touches the scheduling engine, and an adapter can never claim a live
 * connection without passing testConnection against real credentials.
 *
 * Docs are verified per connector before implementation. Calendly's webhook
 * signature scheme was verified against developer.calendly.com (2026-12):
 * header `Calendly-Webhook-Signature: t=<unix>,v1=<hex>`, signed string
 * `<t>.<rawBody>`, HMAC-SHA256, 180s timestamp tolerance.
 */

export interface CredentialField {
  key: string;
  label: string;
  /** Secret fields are write-only: stored encrypted, never rendered back. */
  secret: boolean;
  placeholder?: string;
  help?: string;
}

export interface ExternalEventTypeInfo {
  externalId: string;
  name: string;
  durationMin: number | null;
  active: boolean;
}

export interface ExternalBooking {
  externalId: string;
  startTime: string; // ISO
  endTime: string; // ISO
  status: "active" | "canceled";
  inviteeName?: string;
  inviteeEmail?: string;
  inviteePhone?: string;
}

export interface ExternalWebhookEvent {
  type: string; // e.g. "invitee.created"
  /** Deduplication id from the external system (event/invitee id). */
  externalId: string;
  booking: ExternalBooking;
}

export interface ExternalAdapter {
  id: string;
  label: string;
  /** Public docs URL the clinic admin can verify before connecting. */
  docsUrl: string;
  /** One-line honest description of what this connector can actually do. */
  capabilities: {
    /** Can Knight push new bookings to the external system? */
    canCreateBooking: boolean;
    /** Can Knight pull availability/bookings from the external system? */
    canPullBookings: boolean;
    /** Webhook support (inbound real-time sync). */
    webhooks: boolean;
  };
  credentialFields: CredentialField[];
  /** Fields stored as SAFE config metadata (never secret). */
  configFields: CredentialField[];

  /** Real network call against the vendor API — the ONLY path to "active". */
  testConnection(creds: Record<string, string>): Promise<{ ok: boolean; detail: string }>;

  /**
   * After a successful test, fetch SAFE config metadata (uris, names) to
   * persist in config. Never returns secret material.
   */
  bootstrap(creds: Record<string, string>): Promise<Record<string, unknown>>;

  listEventTypes(
    creds: Record<string, string>,
    config: Record<string, unknown>,
  ): Promise<{ ok: boolean; detail: string; eventTypes?: ExternalEventTypeInfo[] }>;

  /** Bookings overlapping [fromIso, toIso] — used for conflict re-checks. */
  listBookings(
    creds: Record<string, string>,
    config: Record<string, unknown>,
    opts: { fromIso: string; toIso: string },
  ): Promise<{ ok: boolean; detail: string; bookings?: ExternalBooking[] }>;

  /** Verify a webhook signature; false → the request is rejected. */
  verifyWebhook(headers: Record<string, string>, rawBody: string, signingKey: string): boolean;

  /** Parse a verified webhook body into our normal shape; null → ignore. */
  parseWebhookEvent(rawBody: string): ExternalWebhookEvent | null;
}

export const CONNECTOR_IDS = ["calendly", "sandbox"] as const;
export type ConnectorId = (typeof CONNECTOR_IDS)[number];
