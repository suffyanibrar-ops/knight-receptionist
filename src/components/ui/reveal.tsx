"use client";

import * as React from "react";
import { useReveal } from "@/components/lib/use-reveal";

/**
 * Wrapper that fades + rises its children into view on scroll (GSAP).
 * Pass `stagger` to animate `[data-reveal]` children in sequence.
 */
export function Reveal({
  children,
  stagger,
  className,
  as: Tag = "div",
}: {
  children: React.ReactNode;
  stagger?: number;
  className?: string;
  as?: React.ElementType;
}) {
  const ref = useReveal<HTMLDivElement>({ stagger });
  return (
    <Tag ref={ref as never} className={className}>
      {children}
    </Tag>
  );
}
