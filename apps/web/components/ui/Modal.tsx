"use client";

import { useId, useLayoutEffect, useRef, type ComponentType, type SubmitEvent, type ReactNode } from "react";
import { X } from "lucide-react";

interface ModalProps {
  title: string;
  description?: string;
  icon?: ComponentType<{ className?: string }>;
  /** Called when the user dismisses the dialog (Escape, backdrop, close button). */
  onClose: () => void;
  /** When set, the body and footer are wrapped in a <form>. */
  onSubmit?: (e: SubmitEvent<HTMLFormElement>) => void;
  footer?: ReactNode;
  size?: "md" | "lg";
  children: ReactNode;
}

/**
 * Accessible modal built on the native <dialog>: focus stays inside, the page
 * behind is inert, and Escape or a backdrop click closes it.
 * Render it only while open: `{open && <Modal … />}`.
 */
export function Modal({
  title,
  description,
  icon: Icon,
  onClose,
  onSubmit,
  footer,
  size = "md",
  children,
}: ModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);

  // Open on mount. Closing on unmount, or when Next.js hides the route,
  // returns focus to whatever opened the dialog.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const content = (
    <>
      <header className="flex items-start gap-3 border-b border-line px-6 py-4">
        {Icon && (
          <span className="icon-tile mt-0.5">
            <Icon className="h-4 w-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-[15.5px] font-semibold text-fg-strong">
            {title}
          </h2>
          {description && <p className="mt-0.5 text-[13px] text-subtle">{description}</p>}
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close"
          className="btn btn-ghost btn-icon btn-sm -mr-2"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </header>

      <div className="dash-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>

      {footer && (
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-6 py-4">
          {footer}
        </footer>
      )}
    </>
  );
  const layout = "flex max-h-[inherit] flex-col";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      // Every dismissal goes through the native close event. Skip it if the
      // dialog was reopened meanwhile (React dev mode runs effects twice).
      onClose={(e) => {
        if (!e.currentTarget.open) onClose();
      }}
      onMouseDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (pressedBackdrop.current && e.target === e.currentTarget) {
          e.currentTarget.close();
        }
      }}
      className={`dash-pop m-auto w-[calc(100%-2rem)] max-h-[min(90dvh,780px)] overflow-hidden rounded-2xl border border-line bg-surface p-0 text-fg shadow-[0_24px_64px_-16px_rgba(0,0,0,0.85)] backdrop:bg-black/65 backdrop:backdrop-blur-[2px] ${
        size === "lg" ? "max-w-[600px]" : "max-w-[460px]"
      }`}
    >
      {onSubmit ? (
        <form onSubmit={onSubmit} className={layout}>
          {content}
        </form>
      ) : (
        <div className={layout}>{content}</div>
      )}
    </dialog>
  );
}
