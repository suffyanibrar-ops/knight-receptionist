# Knight Reception AI

A premium multi-tenant **AI medical receptionist** for US clinics — Next.js/TypeScript
modular monolith running on an **embedded SQLite database** (zero external services),
Retell AI voice abstraction, and a custom scheduling engine as the single source of
truth for availability and booking.

> **Honesty notice:** this is a demonstration build. It is **not HIPAA compliant**, not
> clinically validated, and not production-ready. It requires independent security, privacy
> and compliance review before handling real patient data. Vendor integrations (Retell,
> Twilio, SMTP) ship as real client code gated behind credentials — until you provide your
> own keys they run against clearly-labeled mock drivers, and nothing claims live delivery.

## Quick start

```bash
npm install
npm run dev               # http://localhost:3000 — works with zero configuration
```

The embedded database is created and seeded automatically on first run (`data/knight.db`).
Demo account: `sarah@riverbend.demo` / `demo-pass-123`.

Platform administration console: `/admin` (demo credentials `admin@knight.demo` /
`demo-admin-123`; production provisions via `PLATFORM_ADMIN_EMAIL` / `PLATFORM_ADMIN_PASSWORD`).

## Embedded database (no Supabase, no external services)

The application runs entirely on **SQLite** (`better-sqlite3`, driver in `src/db/sqlite/`):

- **Schema** (`schema.ts`): faithful port of the original Postgres migrations — tenants,
  memberships, RBAC, providers/schedules, patients, appointments, booking events, AI
  configs, call logs, job queue, messages, knowledge base — plus new tables for the
  waitlist and patient self-service links.
- **Query engine** (`query.ts`): implements the exact PostgREST-style builder the services
  use (`.select().eq().or().order().limit().single()`, inserts/updates/upserts with JSON +
  boolean coercion, resource embedding) — the service layer needed no rewrite.
- **Booking engine** (`rpc.ts`): `book_appointment` / `reschedule_appointment` ported from
  PL/pgSQL to transactional TypeScript (lead time, horizon, working hours, breaks,
  exceptions, buffered overlap checks — all enforced in an immediate transaction).
- **Local auth** (`auth.ts`): scrypt password hashing (node:crypto, constant-time compare),
  revocable session tokens stored as SHA-256 hashes, password-reset tokens.
- **Backups**: copy `data/knight.db` (or `npm run db:backup`). Reset with `npm run db:reset`.

### Demo vs production

| | `KNIGHT_DEMO_MODE=1` (default in dev) | `KNIGHT_DEMO_MODE=0` |
| --- | --- | --- |
| Database content | Seeds the fictional **Riverbend Family Dental (Demo)** clinic | Starts empty; onboarding creates your real clinic |
| Sign-in page | Offers the demo account | Plain sign-in |
| Labeling | "Demonstration build — not HIPAA compliant" | Production label |

Demo seeding ships DOCUMENTED credentials, so it fails closed in production:
a production build (`NODE_ENV=production`) with `KNIGHT_DEMO_MODE` unset starts
in production mode. Development/preview runtimes keep the zero-configuration
demo experience. Production deployments should still set `KNIGHT_DEMO_MODE=0`
explicitly in `.env` (see `.env.example`).

## Clinic-efficiency features

- **Waitlist & cancellation auto-fill** (`/waitlist`): capture patients waiting for an
  earlier opening; when a cancellation happens the calendar drawer instantly proposes the
  best-matching patients (window overlap + provider/type flexibility scoring) — one click
  rebooks the freed slot.
- **Patient self-service confirm/cancel** (`/rsvp/<token>`): every confirmation and reminder
  message carries a private, hashed-token link. Patients confirm or cancel without calling
  the front desk — the single biggest no-show/phone-traffic lever (research: two-way
  reminders cut no-shows 20–75%). Patient-driven cancels honor the appointment-type cutoff.
- **Recurring appointments**: book weekly/bi-weekly series (×4/×6/×8) from the booking
  modal; taken dates are skipped and reported instead of failing the whole series.
- **Day sheet** (`/day-sheet`): printable per-provider agenda with patient phone numbers,
  statuses and counts — the paper safety net front desks rely on.
- **CSV exports**: patients and per-day appointment exports (`/api/v1/export/...`),
  clinic-scoped and permission-checked.
- Reminders (48h/24h), missed-call recovery, follow-up tasks, knowledge base, audit trail,
  RBAC (owner/admin/receptionist/provider/viewer) — carried over from the earlier phases.

## Platform admin console (`/admin`)

A separate identity space for the platform operator (never a clinic member):

- **Overview** — clinic lifecycle counters, real configuration health (database, email/SMS
  providers, voice, scheduler, tools endpoint) and platform usage aggregates.
- **Clinics** — search/filter every clinic; approve, reject (reason required), suspend
  (sessions revoked, jobs paused) and reactivate; per-clinic usage counters and audit trail.
- **AI tool credentials** — mint/rotate/revoke a per-clinic hashed tool key so one leaked
  voice-provider credential cannot cross clinics (global `TOOL_API_KEY` remains the fallback).
- **Operations** — durable background-job monitor: retry or cancel dead/failed sends.
- **Security** — active admin sessions (revocable), hardening status, failed sign-in signals
  for admin AND clinic accounts.
- **Audit history** — every platform action with acting admin and client IP.

## Architecture

```
src/
  app/                    # Next.js App Router — (app) shell, (auth), admin, api/v1, rsvp
  auth/                   # session cookies, RBAC, platform-admin identity, server actions
  core/                   # domain services: scheduling, patients, comm, waitlist, ai
  db/
    client.ts             # dbAdmin() facade (PostgREST-compatible builder)
    sqlite/               # embedded engine: schema, query, rpc, auth, seed
  ui/                     # design system primitives (shared by app AND admin console)
supabase/migrations/      # (removed) — schema now lives in src/db/sqlite/schema.ts
```

- **Jobs**: durable queue in SQLite with dedupe; demo runs an in-process worker, production
  polls the authenticated `/api/v1/jobs/run` cron endpoint (Vercel Cron / any scheduler),
  which also prunes expired sessions hourly. Dead jobs notify the clinic owner by email.
- **AI tools** (`/api/v1/tools/*`): availability, booking, reschedule, cancellation,
  follow-ups, patient lookup — same transactional engine the staff UI uses; authenticated
  by per-clinic scoped keys (preferred) or the global `TOOL_API_KEY`, rate-limited per clinic.
- **Voice**: Retell integration is real client code, gated behind `RETELL_API_KEY`;
  otherwise a clearly-labeled mock driver. Webhook payloads are HMAC-verified, replay-
  windowed and deduplicated; missed calls (`no_answer`/`voicemail`/`failed`) automatically
  create a staff callback task and a consent-gated recovery text.
- **Security**: server-side permission checks on every page/action/API (denials audited),
  tenant isolation in the service layer, strict CSP + HSTS in production, rate-limited
  patient self-service links that revoke on re-issue, session pruning, and the clinic-
  lifecycle gate (pending/suspended/rejected clinics cannot operate).

## Source delivery

The full enhanced source tree ships as `knight-reception-enhanced.zip` (347 files —
secrets, logs, database files and dependency folders excluded). Upload it via
"Add files via upload" (or unzip and push) to replace this README-only layout with the
real source tree.

## Pre-production checklist

- [ ] `KNIGHT_DEMO_MODE=0` + restart (empty DB, real onboarding)
- [ ] Rotate ALL credentials that ever touched the earlier Supabase project
      (service-role key, DB password, `TOOL_API_KEY`) — they were exposed in a public repo
- [ ] `RETELL_API_KEY` + webhook secret; `TWILIO_*` for live SMS; `RESEND_API_KEY` for email
- [ ] Set `APP_URL` to the public URL (used in patient self-service links)
- [ ] Schedule `/api/v1/jobs/run` with `Authorization: Bearer <CRON_SECRET>` every 5 min
- [ ] Schedule `npm run db:backup` (or a filesystem snapshot) — SQLite file = full backup
- [ ] Independent security review + BAA/vendor review before real patient data
