"use client";

import * as React from "react";
import Link from "next/link";
import { gsap } from "gsap";
import { useReveal } from "@/components/lib/use-reveal";
import { useInView } from "@/components/lib/use-in-view";
import {
  IconPhone,
  IconCalendar,
  IconTasks,
  IconCheck,
  IconRefresh,
  IconArrowRight,
} from "@/ui/icons";

/* ── Hero ────────────────────────────────────────────────────────────── */

export function LandingHero() {
  const root = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const el = root.current;
    if (!el || typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ defaults: { ease: "power3.out" } });
      tl.from("[data-hero]", { y: 26, opacity: 0, duration: 0.8, stagger: 0.12 })
        .from("[data-hero-btn]", { y: 20, opacity: 0, duration: 0.6, stagger: 0.1 }, "-=0.4")
        .from("[data-hero-sim]", { y: 34, opacity: 0, duration: 0.9 }, "-=0.2");
    }, el);

    return () => ctx.revert();
  }, []);

  return (
    <div ref={root}>
      <section className="flex flex-col items-center pb-12 pt-14 text-center sm:pt-20">
        <p
          data-hero
          className="mb-6 inline-flex items-center gap-2 rounded-full border border-line bg-surface/80 px-3.5 py-1.5 text-[12px] font-medium text-ink-2 shadow-sm backdrop-blur"
        >
          <span className="relative flex size-1.5">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-60" />
            <span className="relative inline-flex size-1.5 rounded-full bg-accent" />
          </span>
          AI front desk for medical clinics
        </p>
        <h1
          data-hero
          className="text-balance text-[42px] font-semibold leading-[1.08] tracking-tight sm:text-[60px]"
        >
          Your clinic&apos;s phones,
          <br />
          <span className="grad-accent bg-clip-text text-transparent">handled.</span>
        </h1>
        <p data-hero className="mt-6 max-w-2xl text-balance text-[17px] leading-relaxed text-ink-2">
          Knight Reception AI answers patient calls, books and reschedules appointments from your
          real availability, and escalates to your staff — so missed calls stop becoming missed
          patients and your front desk gets its day back.
        </p>
        <div data-hero-btn className="mt-9 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/signup"
            className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-accent px-7 text-sm font-semibold text-accent-ink shadow-lg shadow-accent/20 transition-all hover:-translate-y-0.5 hover:bg-accent-hover hover:shadow-xl hover:shadow-accent/25"
          >
            Create your clinic
            <IconArrowRight className="size-4" />
          </Link>
          <Link
            href="/login"
            className="inline-flex h-12 items-center justify-center rounded-xl border border-line-strong bg-surface px-7 text-sm font-semibold text-ink shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
          >
            Sign in
          </Link>
        </div>
        <p data-hero className="mt-4 text-[12.5px] text-ink-3">
          No credit card · Mock voice driver included for testing · Export your data anytime
        </p>
      </section>

      {/* Live product simulation */}
      <div data-hero-sim className="pb-14">
        <CallFlowSim />
      </div>

      <CapabilityStrip />
    </div>
  );
}

/* ── Call-flow simulation ────────────────────────────────────────────── */

const SIM_STEPS = 7;
const SIM_STEP_MS = [1300, 1600, 1500, 1300, 1500, 1600, 4200];

const TRANSCRIPT = [
  { who: "caller", text: "Hi — I need to move my appointment tomorrow morning." },
  { who: "agent", text: "Of course, Maya. One moment — checking Dr. Chen's live schedule." },
  { who: "caller", text: "Tuesday after 10 would be perfect." },
  { who: "agent", text: "Done — you're booked for Tuesday at 10:30. I've just texted you the details." },
] as const;

const SLOTS = ["Tue 9:00", "Tue 10:30", "Wed 14:15"];
const SELECTED_SLOT = "Tue 10:30";

function CallFlowSim() {
  const [simRef, simInView] = useInView<HTMLDivElement>({ once: false });
  const [step, setStep] = React.useState(0);
  const reduced = React.useRef(false);

  React.useEffect(() => {
    reduced.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }, []);

  // Drive the step machine: advance on a timer while visible, loop forever.
  // Reduced-motion visitors see the finished call instead of an animation.
  React.useEffect(() => {
    if (reduced.current) {
      setStep(SIM_STEPS - 1);
      return;
    }
    if (!simInView) return;
    if (step < 0 || step >= SIM_STEPS) return;
    const t = window.setTimeout(() => {
      setStep((s) => (s + 1) % SIM_STEPS);
    }, SIM_STEP_MS[step]);
    return () => window.clearTimeout(t);
  }, [step, simInView]);

  const replay = () => setStep(0);

  const lineCount = step >= 5 ? 4 : step >= 4 ? 3 : step >= 2 ? 2 : step >= 1 ? 1 : 0;
  const answered = step >= 1;
  const summaryShown = step >= SIM_STEPS - 1;

  return (
    <div ref={simRef} className="relative">
      <div className="surface-card overflow-hidden">
        {/* Window chrome */}
        <div className="flex items-center justify-between gap-2 border-b border-line bg-surface-2/60 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-3">
            <span className="hidden gap-1.5 sm:flex" aria-hidden>
              <span className="size-2.5 rounded-full bg-line-strong" />
              <span className="size-2.5 rounded-full bg-line-strong" />
              <span className="size-2.5 rounded-full bg-line-strong" />
            </span>
            <span className="whitespace-nowrap text-[12px] font-medium text-ink-2">
              Live board — today
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="whitespace-nowrap rounded-full border border-line bg-surface px-2.5 py-1 text-[10.5px] font-medium text-ink-3">
              <span className="hidden sm:inline">Simulated preview · demo data</span>
              <span className="sm:hidden">Simulated</span>
            </span>
            <button
              type="button"
              onClick={replay}
              aria-label="Replay the simulated call"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
            >
              <IconRefresh className="size-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] lg:divide-x lg:divide-line">
          {/* Call panel */}
          <div className="p-5 sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="grad-accent flex size-9 shrink-0 items-center justify-center rounded-full text-[12px] font-bold text-white">
                  MR
                </span>
                <div>
                  <p className="text-[13.5px] font-semibold leading-tight">Maya R.</p>
                  <p className="text-[11.5px] text-ink-3">(505) 555-0117 · returning patient</p>
                </div>
              </div>
              {answered ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 text-[10.5px] font-semibold text-accent">
                  <span className="relative flex size-1.5">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-60" />
                    <span className="relative inline-flex size-1.5 rounded-full bg-accent" />
                  </span>
                  Knight AI answering
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft px-2.5 py-1 text-[10.5px] font-semibold text-warn">
                  <span className="relative flex size-1.5">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-warn opacity-60" />
                    <span className="relative inline-flex size-1.5 rounded-full bg-warn" />
                  </span>
                  Incoming call…
                </span>
              )}
            </div>

            <p className="mt-3 text-[12px] text-ink-3">
              Reason: <span className="text-ink-2">reschedule tomorrow&apos;s appointment</span>
            </p>

            {/* Transcript */}
            <div
              aria-label="Simulated call transcript"
              className="mt-4 flex min-h-[168px] flex-col justify-end gap-2 sm:min-h-[176px]"
            >
              {TRANSCRIPT.slice(0, lineCount).map(({ who, text }) =>
                who === "caller" ? (
                  <div key={text} className="animate-rise flex items-end gap-2">
                    <span className="mb-0.5 size-6 shrink-0 rounded-full bg-surface-2 text-center text-[10px] font-bold leading-6 text-ink-3">
                      M
                    </span>
                    <div className="max-w-[85%] rounded-2xl rounded-bl-sm bg-surface-2 px-3.5 py-2 text-[12.5px] leading-relaxed text-ink">
                      {text}
                    </div>
                  </div>
                ) : (
                  <div key={text} className="animate-rise flex justify-end">
                    <div className="max-w-[85%]">
                      <p className="mb-0.5 text-right text-[9.5px] font-semibold uppercase tracking-wider text-accent">
                        Knight AI
                      </p>
                      <div className="rounded-2xl rounded-br-sm bg-accent-soft px-3.5 py-2 text-[12.5px] leading-relaxed text-ink">
                        {text}
                      </div>
                    </div>
                  </div>
                ),
              )}
            </div>
          </div>

          {/* Actions panel */}
          <div className="border-t border-line p-5 sm:p-6 lg:border-t-0">
            <p className="text-[9.5px] font-semibold uppercase tracking-wider text-ink-3">
              What Knight does, live
            </p>
            <div className="mt-3 flex min-h-[200px] flex-col gap-2.5 sm:min-h-[212px]">
              {step === 0 && (
                <div className="animate-rise flex flex-1 items-center justify-center rounded-xl border border-dashed border-line px-4 text-center text-[12px] text-ink-3">
                  Waiting for the next call — the board updates itself.
                </div>
              )}
              {step === 2 && (
                <div className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3">
                  <span
                    className="size-3.5 shrink-0 rounded-full border-2 border-line-strong border-t-accent animate-spin"
                    aria-hidden
                  />
                  <div>
                    <p className="text-[12.5px] font-medium">Checking real availability</p>
                    <p className="text-[11px] text-ink-3">Live schedules — buffers, exceptions, timezones</p>
                  </div>
                </div>
              )}
              {step >= 3 && (
                <div className="animate-rise rounded-xl border border-line bg-surface px-3.5 py-3">
                  <p className="text-[12.5px] font-medium">Offering real open slots</p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {SLOTS.map((slot) => {
                      const selected = step >= 4 && slot === SELECTED_SLOT;
                      return (
                        <span
                          key={slot}
                          className={
                            "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] transition-colors " +
                            (selected
                              ? "border-accent bg-accent font-semibold text-accent-ink"
                              : "border-line bg-surface text-ink-2")
                          }
                        >
                          {selected && <IconCheck className="size-3" />}
                          {slot}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
              {step >= 5 && (
                <div className="animate-rise flex items-center gap-3 rounded-xl border border-accent/35 bg-accent-soft px-3.5 py-3">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-ink">
                    <IconCalendar className="size-4" />
                  </span>
                  <div>
                    <p className="text-[12.5px] font-semibold">Appointment booked</p>
                    <p className="text-[11px] text-accent">Tue 10:30 · Dr. Chen · New patient intake</p>
                  </div>
                </div>
              )}
              {step >= 5 && (
                <div className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-ink-2">
                    <IconPhone className="size-4" />
                  </span>
                  <div>
                    <p className="text-[12.5px] font-medium">Confirmation sent</p>
                    <p className="text-[11px] text-ink-3">SMS with date, provider and directions</p>
                  </div>
                </div>
              )}
              {step >= 6 && (
                <div className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-ink-2">
                    <IconTasks className="size-4" />
                  </span>
                  <div>
                    <p className="text-[12.5px] font-medium">Follow-up task created</p>
                    <p className="text-[11px] text-ink-3">Intake forms before the visit — assigned to front desk</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Outcome bar */}
        {summaryShown && (
          <div className="animate-fade flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-surface-2/60 px-5 py-3 text-[11.5px] text-ink-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-accent">
              <IconCheck className="size-3.5" />
              Outcome: booked
            </span>
            <span>Duration 1m 42s</span>
            <span className="hidden sm:inline">Transcript saved to the call log</span>
            <span className="hidden md:inline">Zero staff time spent</span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Capability strip (count-up on view) ─────────────────────────────── */

const CAPABILITIES = [
  { target: 100, display: (v: number) => `${v}%`, label: "of calls answered", sub: "first ring — lunch, nights, holidays" },
  { target: 24, display: (v: number) => `${v}/7`, label: "always-on coverage", sub: "after-hours without overtime" },
  { target: 0, display: () => "0", label: "double-bookings", sub: "transactional scheduling engine" },
  { target: 1, display: () => "1", label: "unified board", sub: "calls, bookings and follow-ups" },
];

function CountUp({ target, display }: { target: number; display: (v: number) => string }) {
  const [val, setVal] = React.useState(target);

  React.useEffect(() => {
    let raf = 0;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      raf = requestAnimationFrame(() => setVal(target));
      return () => cancelAnimationFrame(raf);
    }
    const t0 = performance.now();
    const duration = 1100;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / duration);
      setVal(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);

  return <span className="tabular-nums">{display(val)}</span>;
}

function CapabilityStrip() {
  const [stripRef, stripInView] = useInView<HTMLDivElement>({ once: true });
  const revealRef = useReveal<HTMLDivElement>({ y: 20 });

  const setRefs = (el: HTMLDivElement | null) => {
    stripRef.current = el;
    revealRef.current = el;
  };

  return (
    <div ref={setRefs} className="pb-16">
      <div className="surface-card grid grid-cols-2 gap-x-6 gap-y-7 p-6 sm:p-8 lg:grid-cols-4">
        {CAPABILITIES.map(({ target, display, label, sub }) => (
          <div key={label} data-reveal>
            <p className="grad-accent bg-clip-text text-[28px] font-semibold tracking-tight text-transparent sm:text-[32px]">
              {stripInView ? <CountUp target={target} display={display} /> : display(target)}
            </p>
            <p className="mt-1 text-[13px] font-medium">{label}</p>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-3">{sub}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
