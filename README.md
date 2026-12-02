# Knight Reception AI

A premium multi-tenant **AI medical receptionist** SaaS for US clinics — Next.js/TypeScript
modular monolith, PostgreSQL (Supabase), Retell AI voice abstraction, and a custom scheduling
engine as the single source of truth for availability and booking.

> **Honesty notice:** this is a demonstration build. It is **not HIPAA compliant**, not
> clinically validated, and not production-ready for real patient data. It requires an
> independent security, privacy and compliance review before handling PHI. Vendor
> integrations (Retell, Twilio, email) ship as real client code gated behind credentials —
> until you provide your own keys they run against clearly-labeled mock drivers, and nothing
> claims live delivery.

## Security notice (read first)

1. **Rotate the exposed credentials.** The previously uploaded workspace archive contained a
   committed `.env` with a live Supabase service-role key, database password and
   `TOOL_API_KEY`. Treat those credentials as compromised: rotate them in the Supabase
   dashboard (Settings → API / Database) and never store secrets in Git. This repository's
   git history still contains the archive; rotation is mandatory.
2. Configure all secrets through your host's secret manager (Vercel project settings,
   Cloudflare Worker secrets), never in source files. See `.env.example` for the full list.

## What is in the enhanced build (v0.2.0)

- **Demo mode**: with no Supabase credentials the app runs on a fully compatible in-memory
  store (`src/db/demo/`) seeded with a fictional clinic ("Riverbend Family Dental"), so you
  can preview every screen without external services. Set `KNIGHT_DEMO_MODE=0` plus real
  Supabase credentials to switch to the live data layer.
- **Security remediation**: signup no longer auto-confirms accounts (Supabase email
  confirmation + one-time-code callback), migration `0008_row_level_security.sql` enables
  RLS on every table, Resend replaces the unwired SMTP path, the job queue drains via an
  authenticated Vercel Cron endpoint (`/api/v1/jobs/run` + `CRON_SECRET`) instead of an
  in-process interval, and Retell cannot silently publish a mock agent when its key is
  missing.
- **Product surface**: calendar with availability-aware booking, patients (PHI masking),
  calls with structured summaries, follow-ups, messages, knowledge base, analytics dashboard,
  staff/settings/security modules, light/dark theme, command palette.
- **CI**: `.github/workflows/ci.yml` runs install, typecheck, lint, unit tests and build on
  every push/PR. Verified gates: typecheck clean, ESLint clean, 65/65 unit tests green.
- **Deployment presets**: `vercel.json` (cron + headers), `public/_headers` and
  `wrangler.jsonc` (Cloudflare), `CLOUDFLARE_DEPLOYMENT.md` + `DEPLOYMENT_READINESS.md`
  (step-by-step, release sequence and honest gap list).

## Quick start (demo mode, no services needed)

```bash
npm install
npm run dev        # http://localhost:3000 — demo data, clearly labeled
```

Demo login: `sarah@riverbend.demo` / `demo-pass-123`.

## Quick start (real Supabase)

```bash
cp .env.example .env    # fill in Supabase URL + keys, TOOL_API_KEY, CRON_SECRET
# apply migrations 0001–0008 with the Supabase CLI or SQL editor, in order
npm run dev
```

## Repository layout

The full enhanced source tree ships as `knight-reception-enhanced.zip` (prepared from the
remediation workspace — secrets, logs, `.git` history and dependency folders excluded).
Unzip it into this repository (or upload it via "Add files via upload") to replace the
single-archive layout with the real source tree, then let CI verify it.

## Architecture

- **Modular monolith** under `src/core/` — tenancy, scheduling, patients, AI config, calls,
  AI tools, communication (job queue + providers), knowledge base, analytics, audit.
- **App routes** under `src/app/(app)/` — overview, calendar, patients, calls, follow-ups,
  AI receptionist, messages, knowledge base, analytics, settings/*.
- **API** under `src/app/api/v1/` — REST for clinic, availability, appointments, patients,
  calls, tools (server-to-server AI), webhooks (Retell), jobs (queue drain).
- **Data**: Supabase Postgres over HTTPS (service-role); migrations in `supabase/migrations/`;
  availability/booking invariants enforced by SQL functions (`book_appointment` RPC).
- **Security**: RBAC (5 roles × 30 permissions), tenant isolation in the service layer,
  signed webhooks (HMAC-SHA256, ±5 min), API rate limiting, security headers + CSP,
  audit log on every sensitive action, RLS enabled by migration 0008.

See `docs/` for the full design: architecture, roadmap, schema, security plan, design
system, metric definitions and the honest build checklist (including known gaps).

## Remaining before production PHI

Rotate keys → apply migration 0008 → enable Supabase email confirmation → configure
`CRON_SECRET` / `RESEND_API_KEY` / verified `EMAIL_FROM` → live-test Twilio + Retell →
booking concurrency + cross-tenant RLS tests → CI green → independent HIPAA/security review.
The full sequence lives in `DEPLOYMENT_READINESS.md`.
