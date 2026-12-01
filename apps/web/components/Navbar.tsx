"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { GitHubIcon, GITHUB_URL } from "@/components/Icons";

const LINKS = [
  { href: "/#features", label: "Features" },
  { href: "/#how-it-works", label: "How it works" },
  { href: "/#security", label: "Security" },
];

/** Floating marketing nav. The dashboard has its own sidebar, so it is hidden there. */
export function Navbar() {
  const pathname = usePathname();
  if (pathname?.startsWith("/dashboard")) return null;

  return (
    <header className="pointer-events-none fixed inset-x-0 top-4 z-50 flex justify-center px-4">
      <nav
        aria-label="Primary"
        className="glass pointer-events-auto flex w-full max-w-[920px] items-center justify-between rounded-full py-1.5 pr-1.5 pl-4"
      >
        <Link href="/" className="flex items-center gap-2 rounded-full">
          <Image src="/vigil.svg" alt="" width={22} height={22} priority className="h-[22px] w-[22px]" />
          <span className="text-[15px] font-semibold tracking-tight text-fg-strong">Vigil</span>
        </Link>

        <div className="hidden items-center gap-0.5 md:flex">
          {LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="rounded-full px-3 py-1.5 text-[13.5px] font-medium text-muted transition-colors hover:bg-white/[0.05] hover:text-fg-strong"
            >
              {link.label}
            </Link>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Vigil on GitHub"
            className="btn btn-ghost btn-icon btn-sm rounded-full"
          >
            <GitHubIcon className="h-[18px] w-[18px]" />
          </a>
          <Link href="/login" className="btn btn-ghost btn-sm hidden rounded-full sm:inline-flex">
            Log in
          </Link>
          <Link href="/signup" className="btn btn-primary btn-sm rounded-full">
            Get started
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </nav>
    </header>
  );
}
