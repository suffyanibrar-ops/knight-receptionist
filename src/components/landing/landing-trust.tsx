"use client";

import * as React from "react";
import Link from "next/link";
import { useReveal } from "@/components/lib/use-reveal";
import { SectionHead } from "@/components/landing/section-head";
import {
  IconBuilding,
  IconLock,
  IconShield,
  IconDatabase,
  IconChevron,
  IconArrowRight,
  IconAlert,
} from "@/ui/icons";

/* ── Security & trust ────────────────────────────────────────────────── */

const PILLARS = [
  {
    icon: IconBuilding,
    title: "Isolated by design",
    body: "Staff, AI tools and API routes all pass through clinic-scoped checks. Cross-clinic data access is not a bug class here — it is structurally blocked, and denials are logged.",
  },
  {
    icon: IconLock,
    title: "Roles and a full audit trail",
    body: "Role-based permissions govern every action. Sensitive operations — session changes, exports, agent publishing — land in an audit history admins can review.",
  },
  {
    icon: IconShield,
    title: "Verified integrations",
    body: "Voice, SMS and email webhooks are signature-verified and idempotent. Endpoints are rate-limited, and secrets never reach the browser.",
  },
  {
    icon: IconDatabase,
    title: "Your data, your server",
    body: "An embedded database on infrastructure you control — with one-command backup and CSV export. No shared cloud you can't inspect, no vendor lock-in.",
  },
];

export function LandingSecurity() {
  const reveal = useReveal<HTMLDivElement>({ stagger: 0.07, y: 22 });

  return (
    <div ref={reveal}>
      <SectionHead
        eyebrow="Security"
        title="Clinic-grade controls, honestly stated"
        sub="A clinic hands this platform its phone line and its patients' details. Here is what stands between that data and everyone else."
      />
      <div className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {PILLARS.map(({ icon: Icon, title, body }) => (
          <div key={title} data-reveal className="surface-card p-5">
            <span className="mb-3.5 inline-flex size-9 items-center justify-center rounded-lg bg-accent-soft text-accent">
              <Icon className="size-[18px]" />
            </span>
            <h3 className="text-[14px] font-semibold">{title}</h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">{body}</p>
          </div>
        ))}
      </div>
      <div
        data-reveal
        className="mt-5 flex items-start gap-3 rounded-xl border border-warn/30 bg-warn-soft px-4.5 py-3.5 sm:px-5"
      >
        <IconAlert className="mt-0.5 size-4 shrink-0 text-warn" />
        <p className="text-[12.5px] leading-relaxed text-warn">
          <span className="font-semibold">Straight talk:</span> Knight Reception AI is a
          demonstration build and is <span className="font-semibold">not HIPAA compliant</span>. The
          security foundations are real and reviewed — but an independent security and compliance
          review is required before real patient data flows through.
        </p>
      </div>
    </div>
  );
}

/* ── FAQ accordion ───────────────────────────────────────────────────── */

const FAQS = [
  {
    q: "How does it avoid double-booking?",
    a: "Every booking — whether made by the AI on a call or by your staff in the calendar — goes through the same transactional scheduling engine. A slot is only offered when the engine confirms it is free, and two requests for the same slot cannot both succeed. Staff and AI share one source of truth.",
  },
  {
    q: "What happens when a caller needs a human?",
    a: "You define the rules — clinical questions, emergencies, specific patients. The agent can transfer live, take a voicemail, or create a follow-up task with the full transcript and caller details attached, so your staff pick up exactly where the call left off.",
  },
  {
    q: "Can I control exactly what the agent says?",
    a: "Yes. Greetings, tone, after-hours behavior and the knowledge base it draws from are yours to edit. Run a test call to hear the result before publishing, and roll back to the previous version any time — the agent never improvises beyond your approved rules.",
  },
  {
    q: "Where does our data live?",
    a: "In your own deployment. The platform runs on an embedded database on your server — not a shared cloud you can't inspect. Every record is clinic-scoped, backups are one command, and you can export your data to CSV at any time.",
  },
  {
    q: "Do we have to change our phone number?",
    a: "No. Point your existing clinic number at the agent when you are ready — and until then, the built-in call simulator lets your team try every flow without a single real caller hearing a draft.",
  },
  {
    q: "Is it HIPAA compliant?",
    a: "Not yet — and we won't pretend otherwise. This is a demonstration build with strong security foundations (tenant isolation, RBAC, audit logging, signed webhooks). Run an independent compliance review before it handles real patient data.",
  },
];

function FaqItem({ q, a, id }: { q: string; a: string; id: number }) {
  const [open, setOpen] = React.useState(id === 0);
  const panelId = `faq-panel-${id}`;
  const buttonId = `faq-button-${id}`;

  return (
    <div className="border-b border-line last:border-b-0">
      <button
        type="button"
        id={buttonId}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-4 py-4 text-left transition-colors hover:text-accent"
      >
        <span className="text-[14px] font-medium">{q}</span>
        <IconChevron
          className={
            "size-4 shrink-0 text-ink-3 transition-transform duration-200 " +
            (open ? "rotate-90 text-accent" : "")
          }
        />
      </button>
      <div
        id={panelId}
        role="region"
        aria-labelledby={buttonId}
        className={
          "grid transition-[grid-template-rows] duration-200 ease-out " +
          (open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")
        }
      >
        <div className="overflow-hidden">
          <p className="max-w-3xl pb-4 text-[13px] leading-relaxed text-ink-2">{a}</p>
        </div>
      </div>
    </div>
  );
}

export function LandingFaq() {
  const reveal = useReveal<HTMLDivElement>({ y: 22 });

  return (
    <div ref={reveal}>
      <SectionHead
        eyebrow="FAQ"
        title="Questions clinics actually ask"
        sub="Straight answers — including the one most vendors dodge."
      />
      <div data-reveal className="surface-card mt-10 px-6 sm:px-7">
        {FAQS.map(({ q, a }, i) => (
          <FaqItem key={q} q={q} a={a} id={i} />
        ))}
      </div>
    </div>
  );
}

/* ── Final CTA ───────────────────────────────────────────────────── */

export function LandingCta() {
  const reveal = useReveal<HTMLDivElement>({ y: 24 });

  return (
    <div ref={reveal}>
      <section className="grad-accent relative overflow-hidden rounded-2xl px-7 py-12 text-center shadow-xl shadow-accent/15 sm:py-14">
        <div className="absolute inset-0 bg-[radial-gradient(600px_200px_at_50%_0%,rgba(255,255,255,0.18),transparent)]" />
        <h2
          data-reveal
          className="relative text-balance text-[26px] font-semibold tracking-tight text-white sm:text-[30px]"
        >
          Stop losing patients to voicemail.
        </h2>
        <p data-reveal className="relative mx-auto mt-3 max-w-lg text-[14.5px] leading-relaxed text-white/85">
          Create your clinic, tune the agent, run a test call — you&apos;ll know within an afternoon
          whether it earns its place at your front desk.
        </p>
        <div data-reveal className="relative mt-7">
          <Link
            href="/signup"
            className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-white px-8 text-sm font-semibold text-[#14563f] shadow-lg transition-all hover:-translate-y-0.5 hover:shadow-xl"
          >
            Create your clinic — free
            <IconArrowRight className="size-4" />
          </Link>
        </div>
      </section>
    </div>
  );
}
