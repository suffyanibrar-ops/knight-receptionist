"use client";

import * as React from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

/**
 * Reveal-on-scroll using GSAP ScrollTrigger. Elements fade + rise into view
 * the first time they enter the viewport. Honors prefers-reduced-motion.
 *
 * Usage:
 *   const ref = useReveal();
 *   <div ref={ref}>…</div>
 *
 * For staggered children pass `stagger` and tag children with `data-reveal`.
 */
export function useReveal<T extends HTMLElement = HTMLDivElement>(opts?: {
  stagger?: number;
  y?: number;
  duration?: number;
  once?: boolean;
}) {
  const ref = React.useRef<T>(null);

  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === "undefined") return;

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) return; // leave elements visible

    gsap.registerPlugin(ScrollTrigger);

    const y = opts?.y ?? 28;
    const duration = opts?.duration ?? 0.7;
    const stagger = opts?.stagger ?? 0;
    const once = opts?.once ?? true;

    const targets = stagger > 0
      ? Array.from(el.querySelectorAll<HTMLElement>("[data-reveal]"))
      : [el];

    if (targets.length === 0) return;

    // Start hidden, then animate in.
    gsap.set(targets, { opacity: 0, y });

    const trigger = ScrollTrigger.create({
      trigger: el,
      start: "top 88%",
      once,
      onEnter: () => {
        gsap.to(targets, {
          opacity: 1,
          y: 0,
          duration,
          stagger,
          ease: "power3.out",
          overwrite: true,
        });
      },
    });

    return () => {
      trigger.kill();
      gsap.set(targets, { clearProps: "opacity,transform" });
    };
  }, [opts?.stagger, opts?.y, opts?.duration, opts?.once]);

  return ref;
}
