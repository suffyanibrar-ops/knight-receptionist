"use client";

import * as React from "react";
import { useReveal } from "@/components/lib/use-reveal";
import { SectionHead } from "@/components/landing/section-head";
import {
  IconPhone,
  IconCalendar,
  IconTasks,
  IconSpark,
  IconChart,
  IconCheck,
} from "@/ui/icons";

const FEATURES = [
  {
    icon: IconPhone,
    title: "Answers every call",
    body: "A natural-voice AI receptionist picks up on the first ring, follows your clinic's approved answers, and never puts patients on hold.",
    outcome: "No more voicemail roulette",
  },
  {
    icon: IconCalendar,
    title: "Books against real availability",
    body: "Every slot comes from your live schedules — buffers, exceptions and timezones included — so the AI only offers times you can actually keep.",
    outcome: "Zero double-bookings",
  },
  {
    icon: IconTasks,
    title: "Escalates cleanly",
    body: "Human transfer rules, voicemail capture and automatic follow-up tasks when a person is needed — with the full transcript attached.",
    outcome: "Nothing falls through",
  },
  {
    icon: IconSpark,
    title: "An agent you control",
    body: "Draft greetings, voice, escalation and after-hours rules — validate with a test call, publish with one click, roll back anytime.",
    outcome: "You approve every word",
  },
  {
    icon: IconChart,
    title: "Calls become insight",
    body: "Structured call summaries, a follow-up queue your team can work, and analytics on calls, bookings and outcomes — no guesswork.",
    outcome: "See your front desk clearly",
  },
  {
    icon: IconCheck,
    title: "Security by design",
    body: "Multi-tenant isolation, role-based permissions, signed webhooks and audit logging on every sensitive action your platform takes.",
    outcome: "Built for clinic trust",
  },
];

const STEPS = [
  {
    title: "Connect your number",
    body: "Point your clinic's phone line at the agent — or test everything first with the built-in call simulator.",
  },
  {
    title: "Tune the agent",
    body: "Set greeting, hours, escalation and knowledge. Run a test call, publish when it sounds right, roll back if it doesn't.",
  },
  {
    title: "Watch the board",
    body: "Calls, bookings and follow-ups land in one calm dashboard your front desk already understands — no training day required.",
  },
];

export function LandingFeatures() {
  const reveal = useReveal<HTMLDivElement>({ stagger: 0.06, y: 24 });

  return (
    <div ref={reveal}>
      <SectionHead
        eyebrow="What it does"
        title="A front desk that never blinks"
        sub="Six capabilities working together — each one aimed at a specific failure mode of a busy clinic phone line."
      />
      <div className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(({ icon: Icon, title, body, outcome }) => (
          <div
            key={title}
            data-reveal
            className="group surface-card flex flex-col p-5 transition-all duration-200 hover:-translate-y-1 hover:shadow-[var(--shadow-raised)]"
          >
            <span className="mb-3.5 inline-flex size-9 items-center justify-center rounded-lg bg-accent-soft text-accent transition-colors group-hover:bg-accent group-hover:text-accent-ink">
              <Icon className="size-[18px]" />
            </span>
            <h3 className="text-[14.5px] font-semibold">{title}</h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-ink-2">{body}</p>
            <span className="mt-4 inline-flex w-fit items-center rounded-full bg-accent-soft px-2.5 py-1 text-[10.5px] font-semibold text-accent">
              {outcome}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function LandingSteps() {
  const reveal = useReveal<HTMLDivElement>({ stagger: 0.1, y: 24 });

  return (
    <div ref={reveal} className="surface-card grid grid-cols-1 gap-8 p-7 sm:grid-cols-3 sm:p-9">
      <div data-reveal className="sm:col-span-1">
        <h2 className="text-[18px] font-semibold tracking-tight">Live in an afternoon</h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-2">
          Three steps from signup to a receptionist that never sleeps — and never books a slot you
          can&apos;t keep.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-6 sm:col-span-2 sm:grid-cols-3">
        {STEPS.map(({ title, body }, i) => (
          <div key={title} data-reveal>
            <span className="grad-accent flex size-6 items-center justify-center rounded-full text-[11.5px] font-bold text-white">
              {i + 1}
            </span>
            <h3 className="mt-3 text-[13.5px] font-semibold">{title}</h3>
            <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">{body}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
