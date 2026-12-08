"use client";

import * as React from "react";

/**
 * IntersectionObserver hook: tracks whether an element is in the viewport.
 * Used by the landing visuals (call simulation, count-up stats, timeline)
 * so animations only run while the visitor can actually see them.
 *
 * Default `once = true` — the flag latches on first entry and the observer
 * disconnects. Pass `{ once: false }` to track continuously.
 */
export function useInView<T extends HTMLElement = HTMLDivElement>(opts?: {
  once?: boolean;
}) {
  const ref = React.useRef<T>(null);
  const [inView, setInView] = React.useState(false);
  const once = opts?.once ?? true;

  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === "undefined") return;
    if (typeof IntersectionObserver === "undefined") {
      // Ancient browsers: treat everything as visible (async to avoid cascading renders).
      const raf = requestAnimationFrame(() => setInView(true));
      return () => cancelAnimationFrame(raf);
    }

    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          if (once) io.disconnect();
        } else if (!once) {
          setInView(false);
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );

    io.observe(el);
    return () => io.disconnect();
  }, [once]);

  return [ref, inView] as const;
}
