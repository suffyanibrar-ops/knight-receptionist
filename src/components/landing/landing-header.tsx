"use client";

import * as React from "react";
import Link from "next/link";
import { getLenis } from "@/components/lib/smooth-scroll";

const NAV_LINKS = [
  { href: "#features", label: "Features" },
  { href: "#value", label: "Value" },
  { href: "#security", label: "Security" },
  { href: "#faq", label: "FAQ" },
] as const;

/**
 * Sticky marketing header: transparent at the top, gains a blurred surface,
 * hairline and shadow once the page scrolls. Anchor links use Lenis smooth
 * scrolling when available and respect prefers-reduced-motion.
 */
export function LandingHeader() {
  const [scrolled, setScrolled] = React.useState(false);

  React.useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const jump = (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    e.preventDefault();
    const target = document.querySelector(href);
    if (!target) return;
    const lenis = getLenis();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (lenis && !reduce) {
      lenis.scrollTo(target as HTMLElement, { offset: -72 });
    } else {
      target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    }
  };

  return (
    <header
      className={
        "sticky top-0 z-40 transition-all duration-200 " +
        (scrolled
          ? "border-b border-line bg-canvas/80 shadow-sm backdrop-blur-md"
          : "border-b border-transparent bg-transparent")
      }
    >
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-2 px-6 py-3.5">
        <Link href="/" className="flex shrink-0 items-center gap-2.5">
          <span className="grad-accent flex size-8 items-center justify-center rounded-lg text-[13px] font-bold text-white shadow-sm">
            K
          </span>
          <span className="whitespace-nowrap text-[14.5px] font-semibold tracking-tight sm:text-[15px]">
            Knight Reception AI
          </span>
        </Link>
        <nav aria-label="Page sections" className="hidden items-center gap-1 text-[13.5px] md:flex">
          {NAV_LINKS.map(({ href, label }) => (
            <a
              key={href}
              href={href}
              onClick={(e) => jump(e, href)}
              className="rounded-lg px-3 py-2 font-medium text-ink-2 transition-colors hover:bg-surface hover:text-ink"
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-1 text-[13.5px] sm:gap-2">
          <Link
            href="/login"
            className="inline-flex items-center justify-center whitespace-nowrap rounded-lg px-3 py-2 font-medium text-ink-2 transition-colors hover:bg-surface hover:text-ink"
          >
            Sign in
          </Link>
          <Link
            href="/signup"
            className="inline-flex items-center justify-center whitespace-nowrap rounded-lg bg-accent px-3.5 py-2 font-medium text-accent-ink shadow-sm transition-all hover:bg-accent-hover hover:shadow-md sm:px-4"
          >
            Get started
          </Link>
        </div>
      </div>
    </header>
  );
}
