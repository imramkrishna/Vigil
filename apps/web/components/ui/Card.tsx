import type { ComponentType, ReactNode } from "react";

interface CardProps {
  title?: string;
  description?: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  /** Buttons shown on the right of the header. */
  actions?: ReactNode;
  /** Padding for the body; pass "" for edge-to-edge content like lists. */
  bodyClassName?: string;
  className?: string;
  children: ReactNode;
}

/** A surface with an optional header (icon, title, description, actions). */
export function Card({
  title,
  description,
  icon: Icon,
  actions,
  bodyClassName = "p-5",
  className = "",
  children,
}: CardProps) {
  return (
    <section className={`card overflow-hidden ${className}`}>
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            {Icon && (
              <span className="icon-tile">
                <Icon className="h-4 w-4" />
              </span>
            )}
            <div className="min-w-0">
              {title && (
                <h2 className="text-[14.5px] font-semibold text-fg-strong">{title}</h2>
              )}
              {description && (
                <p className="mt-0.5 text-[13px] leading-relaxed text-subtle">
                  {description}
                </p>
              )}
            </div>
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}
