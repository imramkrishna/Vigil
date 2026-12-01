import type { ComponentProps, ComponentType, ReactNode } from "react";
import { ChevronDown } from "lucide-react";

interface FieldProps {
  label: string;
  /** id of the control this label belongs to. */
  htmlFor: string;
  /** Persistent help text, shown when there is no error. */
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  className?: string;
  children: ReactNode;
}

/** A labelled form control with optional hint or error text below it. */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  optional,
  className,
  children,
}: FieldProps) {
  return (
    <div className={className}>
      <label
        htmlFor={htmlFor}
        className="mb-1.5 flex items-baseline justify-between gap-2 text-[13px] font-medium text-fg"
      >
        <span>{label}</span>
        {optional && (
          <span className="text-[12px] font-normal text-subtle">Optional</span>
        )}
      </label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} role="alert" className="mt-1.5 text-[12.5px] text-rose-300">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${htmlFor}-hint`} className="mt-1.5 text-[12.5px] leading-relaxed text-subtle">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

type TextInputProps = ComponentProps<"input"> & {
  icon?: ComponentType<{ className?: string }>;
  /** Content pinned to the right edge, e.g. a show-password toggle. */
  trailing?: ReactNode;
};

/** Text input with an optional leading icon and trailing slot. */
export function TextInput({ icon: Icon, trailing, className = "", ...props }: TextInputProps) {
  const input = (
    <input
      {...props}
      className={`field ${Icon ? "pl-9" : ""} ${trailing ? "pr-10" : ""} ${className}`}
    />
  );
  if (!Icon && !trailing) return input;

  return (
    <div className="relative">
      {Icon && (
        <Icon
          className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-subtle"
        />
      )}
      {input}
      {trailing && (
        <div className="absolute inset-y-0 right-1 flex items-center">{trailing}</div>
      )}
    </div>
  );
}

/** Native select styled like the other fields. */
export function Select({ className = "", children, ...props }: ComponentProps<"select">) {
  return (
    <div className="relative">
      <select {...props} className={`field cursor-pointer appearance-none pr-9 ${className}`}>
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-subtle"
      />
    </div>
  );
}

export function TextArea({ className = "", ...props }: ComponentProps<"textarea">) {
  return <textarea {...props} className={`field ${className}`} />;
}
