import Image from "next/image";
import type { ReactNode } from "react";
import { AuroraBackground } from "@/components/AuroraBackground";

interface AuthShellProps {
  title: string;
  subtitle: string;
  /** Line under the card, e.g. a link to the other auth page. */
  footer: ReactNode;
  children: ReactNode;
}

/** Centered card layout shared by the login and signup pages. */
export function AuthShell({ title, subtitle, footer, children }: AuthShellProps) {
  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-clip bg-ink">
      <AuroraBackground />
      <main className="relative mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center px-4 pt-28 pb-12">
        <div className="glass rounded-2xl p-7 sm:p-8">
          <Image src="/vigil.svg" alt="" width={32} height={32} className="h-8 w-8" />
          <h1 className="mt-5 text-[24px] font-semibold tracking-[-0.025em] text-fg-strong">
            {title}
          </h1>
          <p className="mt-1.5 text-[14px] text-muted">{subtitle}</p>
          <div className="mt-6">{children}</div>
        </div>
        <p className="mt-6 text-center text-[13.5px] text-subtle">{footer}</p>
      </main>
    </div>
  );
}

export function AuthDivider() {
  return (
    <div className="my-5 flex items-center gap-3" aria-hidden="true">
      <div className="h-px flex-1 bg-line" />
      <span className="text-[12px] text-subtle">or continue with email</span>
      <div className="h-px flex-1 bg-line" />
    </div>
  );
}
