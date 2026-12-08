"use client";

import * as React from "react";
import { useReveal } from "@/components/lib/use-reveal";
import { useInView } from "@/components/lib/use-in-view";
import { SectionHead } from "@/components/landing/section-head";
import { IconClock, IconPhone, IconMoon, IconCalendar, IconCheck } from "@/ui/icons";

/* ── Impact calculator ───────────────────────────────────────────────── */

const WEEKS_PER_MONTH = 4.33;
const MINUTES_PER_HANDLED_CALL = 4;

function money(v: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(v);
}

function Slider({
  label,
  hint,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const id = React.useId();
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-[13px] font-medium">
          {label}
        </label>
        <span className="rounded-md bg-accent-soft px-2 py-0.5 text-[12.5px] font-semibold tabular-nums text-accent">
          {display(value)}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2.5 w-full"
        style={{ accentColor: "var(--accent)" }}
        aria-valuetext={display(value)}
      />
      <p className="mt-1 text-[11px] leading-relaxed text-ink-3">{hint}</p>
    </div>
  );
}

function ResultCard({
  label,
  value,
  sub,
  highlight = false,
}: {
  label: string;
  value: string;
  sub: string;
  highlight?: boolean;
}) {
  return (
    <div
      className={
        "surface-card p-5 " + (highlight ? "border-accent/40 shadow-[var(--shadow-raised)]" : "")
      }
    >
      <p className="text-[12px] font-medium text-ink-2">{label}</p>
      <p
        key={value}
        className={
          "animate-rise mt-1.5 text-[30px] font-semibold tracking-tight tabular-nums " +
          (highlight ? "text-accent" : "")
        }
      >
        {value}
      </p>
      <p className="mt-1 text-[11.5px] leading-relaxed text-ink-3">{sub}</p>
    </div>
  );
}

export function ImpactCalculator() {
  const [calls, setCalls] = React.useState(120);
  const [missedPct, setMissedPct] = React.useState(25);
  const [visitValue, setVisitValue] = React.useState(140);
  const [bookRate, setBookRate] = React.useState(60);

  const model = React.useMemo(() => {
    const missedPerWeek = Math.round((calls * missedPct) / 100);
    const recoveredPerWeek = Math.round((missedPerWeek * bookRate) / 100);
    const recoveredPerMonth = Math.round(recoveredPerWeek * WEEKS_PER_MONTH);
    const revenueYear = Math.round(recoveredPerWeek * 52 * visitValue);
    const hoursBackMonth = Math.round((calls * MINUTES_PER_HANDLED_CALL * WEEKS_PER_MONTH) / 60);
    return { missedPerWeek, recoveredPerMonth, revenueYear, hoursBackMonth };
  }, [calls, missedPct, visitValue, bookRate]);

  return (
    <div className="mt-10 grid grid-cols-1 gap-4 lg:grid-cols-[1fr_1.05fr] lg:gap-6">
      {/* Inputs */}
      <div className="surface-card flex flex-col gap-6 p-6 sm:p-7">
        <p className="text-[13px] font-semibold">Your clinic, roughly</p>
        <Slider
          label="Inbound calls per week"
          hint="Everything that rings the front desk — appointments, refills, questions."
          value={calls}
          min={20}
          max={400}
          step={10}
          display={(v) => `${v}`}
          onChange={setCalls}
        />
        <Slider
          label="Missed during opening hours"
          hint="Ringing out, hold timeouts, one line, lunch — the calls nobody could take."
          value={missedPct}
          min={5}
          max={60}
          step={1}
          display={(v) => `${v}%`}
          onChange={setMissedPct}
        />
        <Slider
          label="Average revenue per visit"
          hint="Use your collected average across visit types."
          value={visitValue}
          min={50}
          max={500}
          step={5}
          display={(v) => money(v)}
          onChange={setVisitValue}
        />
        <Slider
          label="Recovered callers who book"
          hint="Of the calls the agent takes instead of voicemail, how many turn into appointments."
          value={bookRate}
          min={20}
          max={90}
          step={1}
          display={(v) => `${v}%`}
          onChange={setBookRate}
        />
      </div>

      {/* Results */}
      <div aria-live="polite" className="flex flex-col gap-4">
        <ResultCard
          highlight
          label="Recovered bookings per month"
          value={`${model.recoveredPerMonth}`}
          sub={`${model.missedPerWeek} missed calls a week × ${bookRate}% booked — back in the calendar instead of another clinic's.`}
        />
        <ResultCard
          label="Recovered revenue per year"
          value={money(model.revenueYear)}
          sub="Recovered bookings × your average visit value. Illustrative — the mechanism is the point."
        />
        <ResultCard
          label="Front-desk hours returned per month"
          value={`${model.hoursBackMonth} h`}
          sub={`The agent takes every call instead of your staff — about ${MINUTES_PER_HANDLED_CALL} minutes per call back to the desk.`}
        />
        <p className="px-1 text-[11px] leading-relaxed text-ink-3">
          Illustrative model: {WEEKS_PER_MONTH} weeks per month; recovered = calls the agent answers
          and books at your conversion rate. It is a lever to explore, not a promise — your real
          numbers come from the platform&apos;s own call analytics once live.
        </p>
      </div>
    </div>
  );
}

/* ── A day with Knight (auto-advancing timeline) ─────────────────────── */

const DAY_SEGMENTS = [
  {
    time: "07:15",
    chip: "Before hours",
    title: "Before the doors open",
    icon: IconClock,
    body: "Today's day sheet is already on the board. Reminder calls and texts go out for every appointment, so no-shows start dropping before the first patient arrives.",
    tags: ["Reminders", "Day sheet"],
  },
  {
    time: "12:40",
    chip: "Lunch rush",
    title: "The lunch rush, without the hold queue",
    icon: IconPhone,
    body: "Three calls arrive while the desk is at lunch. All three are answered instantly — two book straight into real openings, one needs a human and escalates with the full transcript attached.",
    tags: ["Calls", "Calendar", "Escalation"],
  },
  {
    time: "18:30",
    chip: "After hours",
    title: "After hours, still on duty",
    icon: IconMoon,
    body: "A patient calls at 18:30 with a sore throat. The agent follows your after-hours rules, offers tomorrow's real openings, and books one — the transcript is on the board before your staff arrive.",
    tags: ["After-hours", "Knowledge base"],
  },
  {
    time: "21:40",
    chip: "Cancellation",
    title: "A cancellation, refilled overnight",
    icon: IconCalendar,
    body: "A cancellation opens 9:00 tomorrow. The waitlist gets an automatic offer, the first patient to confirm fills the slot, and the calendar updates itself while the clinic sleeps.",
    tags: ["Waitlist", "Confirmations"],
  },
];

const SEGMENT_MS = 6000;

function DayTimeline() {
  const [active, setActive] = React.useState(0);
  const [paused, setPaused] = React.useState(false);
  const [tlRef, tlInView] = useInView<HTMLDivElement>({ once: false });
  const reduced = React.useRef(false);

  React.useEffect(() => {
    reduced.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }, []);

  // Auto-advance while visible and not hovered/focused; manual only if the
  // visitor prefers reduced motion.
  React.useEffect(() => {
    if (reduced.current || paused || !tlInView) return;
    const t = window.setTimeout(
      () => setActive((a) => (a + 1) % DAY_SEGMENTS.length),
      SEGMENT_MS,
    );
    return () => window.clearTimeout(t);
  }, [active, paused, tlInView]);

  const segment = DAY_SEGMENTS[active];
  const Icon = segment.icon;

  return (
    <div ref={tlRef}>
      <SectionHead
        eyebrow="A day with Knight"
        title="Every hour, something handled"
        sub="Efficiency is not one big feature — it is small recoveries compounding across the day. Step through a typical one."
      />

      <div
        className="surface-card mt-10 overflow-hidden"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)}
        onBlur={() => setPaused(false)}
      >
        <div
          role="tablist"
          aria-label="A day with Knight Reception AI"
          className="grid grid-cols-2 border-b border-line bg-surface-2/50 sm:grid-cols-4"
        >
          {DAY_SEGMENTS.map((seg, i) => {
            const isActive = i === active;
            return (
              <button
                key={seg.time}
                role="tab"
                id={`day-tab-${i}`}
                aria-selected={isActive}
                aria-controls="day-panel"
                type="button"
                onClick={() => setActive(i)}
                className={
                  "relative flex flex-col items-start gap-0.5 px-4 py-3.5 text-left transition-colors sm:px-5 " +
                  (isActive
                    ? "text-ink"
                    : "text-ink-3 hover:bg-surface hover:text-ink-2")
                }
              >
                <span className="text-[12.5px] font-semibold tabular-nums">{seg.time}</span>
                <span className="text-[11px]">{seg.chip}</span>
                {isActive && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-line">
                    <span
                      key={active}
                      className="block h-full bg-accent"
                      style={{
                        animation: "daybar 6000ms linear forwards",
                        animationPlayState: paused || !tlInView ? "paused" : "running",
                      }}
                    />
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id="day-panel"
          aria-labelledby={`day-tab-${active}`}
          className="grid min-h-[196px] grid-cols-1 gap-6 p-6 sm:min-h-[180px] sm:p-8 md:grid-cols-[auto_1fr] md:items-start"
        >
          <span
            key={`icon-${active}`}
            className="animate-rise grad-accent flex size-11 items-center justify-center rounded-xl text-white shadow-md shadow-accent/20"
          >
            <Icon className="size-5" />
          </span>
          <div key={`body-${active}`} className="animate-rise">
            <h3 className="text-[16px] font-semibold tracking-tight">{segment.title}</h3>
            <p className="mt-2 max-w-xl text-[13.5px] leading-relaxed text-ink-2">{segment.body}</p>
            <div className="mt-3.5 flex flex-wrap gap-2">
              {segment.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-[10.5px] font-medium text-ink-2"
                >
                  <IconCheck className="size-3 text-accent" />
                  {tag}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      <p className="mt-3 text-center text-[11px] text-ink-3">
        Auto-advancing — hover or focus to pause, or click a time to jump.
      </p>
    </div>
  );
}

/* ── Section wrapper ─────────────────────────────────────────────── */

export function LandingValue() {
  const headReveal = useReveal<HTMLDivElement>({ y: 24 });

  return (
    <div>
      <div ref={headReveal}>
        <SectionHead
          eyebrow="Why it pays for itself"
          title="What recovered calls are worth"
          sub="Move the sliders to your clinic's shape. The math is deliberately simple — the point is the mechanism, not a magic number."
        />
      </div>
      <div className="mt-10">
        <ImpactCalculator />
      </div>
      <div className="mt-16">
        <DayTimeline />
      </div>
    </div>
  );
}
