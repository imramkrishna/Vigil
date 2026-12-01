import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { Severity, SuggestedFix } from "@/types/vigil";

const TONES = {
  neutral: "bg-white/[0.06] text-muted",
  success: "bg-emerald-500/12 text-emerald-300",
  warning: "bg-amber-500/12 text-amber-300",
  danger: "bg-rose-500/12 text-rose-300",
  accent: "bg-accent/15 text-accent-fg",
} as const;

export type BadgeTone = keyof typeof TONES;

export const SEVERITY_TONE: Record<Severity, BadgeTone> = {
  "SEV-1": "danger",
  "SEV-2": "warning",
  "SEV-3": "neutral",
};

export const PRIORITY_TONE: Record<SuggestedFix["priority"], BadgeTone> = {
  P0: "danger",
  P1: "warning",
  P2: "neutral",
};

interface BadgeProps {
  tone?: BadgeTone;
  icon?: LucideIcon;
  /** Spin the icon, for in-progress states. */
  spin?: boolean;
  mono?: boolean;
  className?: string;
  children: ReactNode;
}

/** Small pill for statuses, severities and counts. */
export function Badge({
  tone = "neutral",
  icon: Icon,
  spin,
  mono,
  className = "",
  children,
}: BadgeProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium ${
        mono ? "font-mono" : ""
      } ${TONES[tone]} ${className}`}
    >
      {Icon && (
        <Icon className={`h-3 w-3 ${spin ? "animate-spin" : ""}`} aria-hidden="true" />
      )}
      {children}
    </span>
  );
}
