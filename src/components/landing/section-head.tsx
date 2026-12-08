import * as React from "react";

/**
 * Shared section header for the landing page: eyebrow, headline, subline.
 * Pure presentational — no hooks, safe to use from client components.
 */
export function SectionHead({
  eyebrow,
  title,
  sub,
  align = "center",
}: {
  eyebrow: string;
  title: React.ReactNode;
  sub: string;
  align?: "center" | "left";
}) {
  const centered = align === "center";
  return (
    <div className={centered ? "mx-auto max-w-2xl text-center" : "max-w-2xl"}>
      <p className="text-[11.5px] font-semibold uppercase tracking-[0.14em] text-accent">{eyebrow}</p>
      <h2 className="mt-2.5 text-balance text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">
        {title}
      </h2>
      <p className="mt-3 text-balance text-[14.5px] leading-relaxed text-ink-2">{sub}</p>
    </div>
  );
}
