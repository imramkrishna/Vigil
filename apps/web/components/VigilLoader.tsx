"use client";

import { useId } from "react";
import Image from "next/image";

interface VigilLoaderProps {
  /**
   * - "fullscreen": full-viewport loader for route transitions and auth checks
   *   (pass the page background via className)
   * - "section": centered loader inside a card or panel
   * - "inline": compact row, e.g. while a response is generating
   */
  variant?: "fullscreen" | "section" | "inline";
  label?: string;
  className?: string;
}

const MARK_SIZES = {
  lg: { box: "h-16 w-16", img: 28, stroke: 2.5 },
  md: { box: "h-12 w-12", img: 22, stroke: 2.5 },
  sm: { box: "h-7 w-7", img: 14, stroke: 3 },
};

/** The Vigil logo inside a spinning warm ring. */
function LogoMark({ size }: { size: keyof typeof MARK_SIZES }) {
  const gradientId = useId();
  const dims = MARK_SIZES[size];

  return (
    <span className={`relative inline-flex shrink-0 items-center justify-center ${dims.box}`}>
      <svg
        aria-hidden="true"
        viewBox="0 0 48 48"
        fill="none"
        className="absolute inset-0 h-full w-full animate-spin [animation-duration:0.95s]"
      >
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#ffb347" />
            <stop offset="55%" stopColor="#e56b4e" />
            <stop offset="100%" stopColor="#e56b4e" stopOpacity="0" />
          </linearGradient>
        </defs>
        <circle cx="24" cy="24" r="21" stroke="rgb(255 255 255 / 0.08)" strokeWidth={dims.stroke} />
        <circle
          cx="24"
          cy="24"
          r="21"
          stroke={`url(#${gradientId})`}
          strokeWidth={dims.stroke}
          strokeLinecap="round"
          strokeDasharray="62 72"
        />
      </svg>
      <Image
        src="/vigil.svg"
        alt=""
        width={dims.img}
        height={dims.img}
        priority={size === "lg"}
        className="vigil-breathe relative object-contain"
      />
    </span>
  );
}

export function VigilLoader({ variant = "section", label, className = "" }: VigilLoaderProps) {
  const a11y = {
    role: "status",
    "aria-live": "polite" as const,
    "aria-label": label || "Loading",
  };

  if (variant === "inline") {
    return (
      <div {...a11y} className={`inline-flex items-center gap-2.5 text-[13px] text-muted ${className}`}>
        <LogoMark size="sm" />
        {label && <span>{label}</span>}
      </div>
    );
  }

  if (variant === "fullscreen") {
    return (
      <div
        {...a11y}
        className={`dash-fade flex min-h-dvh w-full flex-col items-center justify-center gap-3.5 ${className}`}
      >
        <LogoMark size="lg" />
        {label && <p className="text-[13px] font-medium text-subtle">{label}</p>}
      </div>
    );
  }

  return (
    <div
      {...a11y}
      className={`dash-fade flex flex-col items-center justify-center gap-3 py-14 text-center ${className}`}
    >
      <LogoMark size="md" />
      {label && <p className="text-[13px] text-subtle">{label}</p>}
    </div>
  );
}
