import * as React from "react";
import { Spinner } from "@/ui/spinner";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "accent-soft";
type Size = "sm" | "md" | "lg";

const VARIANT: Record<Variant, string> = {
  primary:
    "bg-accent text-accent-ink shadow-sm hover:bg-accent-hover hover:shadow-md active:opacity-90 disabled:opacity-50",
  secondary:
    "bg-surface text-ink border border-line-strong shadow-sm hover:bg-surface-2 hover:shadow disabled:opacity-50",
  ghost: "text-ink-2 hover:text-ink hover:bg-surface-2 disabled:opacity-50",
  danger: "bg-danger text-white hover:opacity-90 disabled:opacity-50",
  "accent-soft": "bg-accent-soft text-accent hover:opacity-90 disabled:opacity-50",
};

const SIZE: Record<Size, string> = {
  sm: "h-8 px-3 text-[13px] gap-1.5",
  md: "h-9 px-4 text-sm gap-2",
  lg: "h-11 px-5 text-sm gap-2",
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = "primary", size = "md", loading = false, disabled, className = "", children, ...props }, ref) => (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center rounded-lg font-medium transition-all duration-150 select-none
        focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2
        disabled:cursor-not-allowed ${VARIANT[variant]} ${SIZE[size]} ${className}`}
      {...props}
    >
      {loading && <Spinner className="size-3.5" />}
      {children}
    </button>
  ),
);
Button.displayName = "Button";
