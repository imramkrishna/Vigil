import type { ReactNode } from "react";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";

const TONES = {
  success: {
    icon: CircleCheck,
    className: "border-emerald-500/20 bg-emerald-500/10 text-emerald-200",
  },
  error: {
    icon: CircleAlert,
    className: "border-rose-500/25 bg-rose-500/10 text-rose-200",
  },
  info: {
    icon: Info,
    className: "border-line bg-white/[0.03] text-muted",
  },
} as const;

interface NoticeProps {
  tone?: keyof typeof TONES;
  onDismiss?: () => void;
  className?: string;
  children: ReactNode;
}

/** Inline feedback message. Errors are announced to screen readers immediately. */
export function Notice({ tone = "info", onDismiss, className = "", children }: NoticeProps) {
  const { icon: Icon, className: toneClass } = TONES[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] leading-relaxed ${toneClass} ${className}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="-mr-1 cursor-pointer rounded-md p-1 opacity-70 transition-opacity hover:bg-white/[0.06] hover:opacity-100"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
