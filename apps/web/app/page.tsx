import type { ComponentType } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  CircleCheck,
  Cloud,
  Database,
  FileText,
  GitBranch,
  ListOrdered,
  LockKeyhole,
  MessageSquare,
  Plug,
  Quote,
  ScrollText,
  Server,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import { AuroraBackground } from "@/components/AuroraBackground";
import { GitHubIcon, GITHUB_URL } from "@/components/Icons";
import { ProductPreview } from "@/components/landing/ProductPreview";

const HIGHLIGHTS = ["Read-only access", "Secrets redacted", "Every claim cited"];

// Lucide icons and GitHubIcon both hide themselves from screen readers.
const INTEGRATIONS: { icon: ComponentType<{ className?: string }>; label: string }[] = [
  { icon: GitHubIcon, label: "GitHub" },
  { icon: Cloud, label: "Cloud Run" },
  { icon: Server, label: "Compute Engine" },
  { icon: FileText, label: "PDF runbooks" },
];

const FEATURES: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: GitBranch,
    title: "Knows what shipped",
    body: "Pulls recent commits and diffs from GitHub, so every investigation starts from what actually changed.",
  },
  {
    icon: ScrollText,
    title: "Reads your live logs",
    body: "Queries Cloud Run and Compute Engine logs through Cloud Logging, filtered to the failure window.",
  },
  {
    icon: BookOpen,
    title: "Grounded in your runbooks",
    body: "Hybrid vector and keyword search over the PDFs you upload, so fixes follow your own playbooks.",
  },
  {
    icon: ListOrdered,
    title: "Ranked root causes",
    body: "Hypotheses scored by confidence, each tied to the deploy, log line or runbook passage behind it.",
  },
  {
    icon: SquareTerminal,
    title: "Fixes you can run",
    body: "Prioritized P0–P2 actions with the exact command or patch, ready to copy.",
  },
  {
    icon: Quote,
    title: "Cited, not guessed",
    body: "Every answer links to its sources, and claims that can't be grounded are flagged for review.",
  },
];

const STEPS: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: Plug,
    title: "Connect your stack",
    body: "Link GitHub and a read-only Google Cloud service account, then upload your runbooks.",
  },
  {
    icon: MessageSquare,
    title: "Describe the failure",
    body: "Paste an error, name the service, or just say what broke and when.",
  },
  {
    icon: Sparkles,
    title: "Get causes and fixes",
    body: "Vigil checks deploys, logs and runbooks, then returns ranked causes with fixes to run.",
  },
];

const SECURITY: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: LockKeyhole,
    title: "Read-only by design",
    body: "Vigil needs only the Logs Viewer role in Google Cloud and read access to your repositories.",
  },
  {
    icon: ShieldCheck,
    title: "Secrets stay secret",
    body: "Tokens, keys and passwords are redacted from logs before they reach the model. Service account keys are encrypted with AES-256-GCM.",
  },
  {
    icon: Database,
    title: "Isolated per workspace",
    body: "Every query runs under Postgres row-level security scoped to your workspace.",
  },
];

function SectionHeading({ eyebrow, title, body }: { eyebrow: string; title: string; body: string }) {
  return (
    <div className="mx-auto max-w-[640px] text-center">
      <p className="text-[13px] font-medium text-accent-fg">{eyebrow}</p>
      <h2 className="mt-2 text-[30px] font-semibold tracking-[-0.025em] text-balance text-fg-strong sm:text-[38px]">
        {title}
      </h2>
      <p className="mt-3 text-[16px] leading-relaxed text-muted">{body}</p>
    </div>
  );
}

export default function HomePage() {
  return (
    <div className="relative min-h-dvh overflow-x-clip bg-ink">
      <AuroraBackground />

      <main className="relative">
        {/* Hero */}
        <section className="mx-auto flex max-w-[1120px] flex-col items-center px-4 pt-32 text-center sm:px-6 sm:pt-40">
          <span className="inline-flex items-center gap-2 rounded-full border border-line bg-white/[0.04] px-3 py-1 text-[12.5px] font-medium text-muted backdrop-blur">
            <Sparkles className="h-3.5 w-3.5 text-glow" aria-hidden="true" />
            AI copilot for deployment failures
          </span>

          <h1 className="mt-6 max-w-[900px] text-[40px] leading-[1.08] font-semibold tracking-[-0.035em] text-balance text-white sm:text-[56px] lg:text-[64px]">
            Deployment failure evaluation,{" "}
            <span className="text-gradient-warm">grounded</span> in every runbook.
          </h1>

          <p className="mt-5 max-w-[620px] text-[17px] leading-relaxed text-muted sm:text-[18px]">
            Vigil correlates your recent GitHub deploys, live Cloud Run and VM logs, and indexed
            runbooks to rank the likely root causes and suggest fixes you can run.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link href="/signup" className="btn btn-primary btn-lg">
              Get started free
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-outline btn-lg backdrop-blur"
            >
              <GitHubIcon className="h-4 w-4" />
              Star on GitHub
            </a>
          </div>

          <ul className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[13px] text-subtle">
            {HIGHLIGHTS.map((item) => (
              <li key={item} className="flex items-center gap-1.5">
                <CircleCheck className="h-3.5 w-3.5 text-emerald-400/90" aria-hidden="true" />
                {item}
              </li>
            ))}
          </ul>

          <div className="mt-16 w-full sm:mt-20">
            <ProductPreview />
          </div>

          <div className="mt-14 flex flex-col items-center gap-4">
            <p className="text-[12.5px] font-medium tracking-wide text-subtle uppercase">Works with</p>
            <ul className="flex flex-wrap items-center justify-center gap-2.5">
              {INTEGRATIONS.map(({ icon: Icon, label }) => (
                <li
                  key={label}
                  className="flex items-center gap-2 rounded-full border border-line bg-white/[0.03] px-3.5 py-1.5 text-[13px] text-muted"
                >
                  <Icon className="h-4 w-4 text-fg" />
                  {label}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Features */}
        <section id="features" className="mx-auto max-w-[1120px] scroll-mt-28 px-4 pt-32 sm:px-6">
          <SectionHeading
            eyebrow="Features"
            title="Built to be trusted at 3 a.m."
            body="Vigil does the digging an on-call engineer would do, and shows its work."
          />
          <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, body }) => (
              <article
                key={title}
                className="group rounded-2xl border border-line bg-white/[0.02] p-6 transition-colors hover:border-line-strong hover:bg-white/[0.035]"
              >
                <span className="icon-tile">
                  <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                </span>
                <h3 className="mt-4 text-[16px] font-semibold text-fg-strong">{title}</h3>
                <p className="mt-1.5 text-[14px] leading-relaxed text-muted">{body}</p>
              </article>
            ))}
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="mx-auto max-w-[1120px] scroll-mt-28 px-4 pt-32 sm:px-6">
          <SectionHeading
            eyebrow="How it works"
            title="From “it broke” to a fix in three steps"
            body="Set it up once. After that, every investigation starts with a sentence."
          />
          <div className="relative mt-14">
            <div
              aria-hidden="true"
              className="absolute top-6 right-[16%] left-[16%] hidden h-px bg-gradient-to-r from-transparent via-line-strong to-transparent md:block"
            />
            <ol className="grid gap-10 md:grid-cols-3 md:gap-6">
              {STEPS.map(({ icon: Icon, title, body }, i) => (
                <li key={title} className="relative flex flex-col items-center text-center">
                  <span className="relative flex h-12 w-12 items-center justify-center rounded-2xl border border-line-strong bg-surface text-fg-strong shadow-[0_8px_24px_-8px_rgba(0,0,0,0.8)]">
                    <Icon className="h-5 w-5" />
                    <span className="absolute -top-2 -right-2 flex h-5 w-5 items-center justify-center rounded-full bg-accent font-mono text-[10.5px] font-medium text-white">
                      {i + 1}
                    </span>
                  </span>
                  <h3 className="mt-5 text-[16px] font-semibold text-fg-strong">{title}</h3>
                  <p className="mt-1.5 max-w-[280px] text-[14px] leading-relaxed text-muted">
                    {body}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Security */}
        <section id="security" className="mx-auto max-w-[1120px] scroll-mt-28 px-4 pt-32 sm:px-6">
          <div className="rounded-3xl border border-line bg-gradient-to-b from-white/[0.035] to-transparent p-6 sm:p-10">
            <div className="max-w-[560px]">
              <p className="text-[13px] font-medium text-accent-fg">Security</p>
              <h2 className="mt-2 text-[28px] font-semibold tracking-[-0.025em] text-balance text-fg-strong sm:text-[34px]">
                Your logs and code stay yours
              </h2>
            </div>
            <div className="mt-8 grid gap-6 md:grid-cols-3">
              {SECURITY.map(({ icon: Icon, title, body }) => (
                <div key={title}>
                  <Icon className="h-5 w-5 text-glow" aria-hidden="true" />
                  <h3 className="mt-3 text-[15px] font-semibold text-fg-strong">{title}</h3>
                  <p className="mt-1.5 text-[14px] leading-relaxed text-muted">{body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Call to action */}
        <section className="mx-auto max-w-[1120px] px-4 py-32 sm:px-6">
          <div className="relative overflow-hidden rounded-3xl border border-line bg-surface px-6 py-14 text-center sm:px-12">
            <div
              aria-hidden="true"
              className="absolute inset-x-0 -top-24 mx-auto h-56 max-w-[640px] rounded-full bg-[radial-gradient(closest-side,rgb(229_107_78/0.35),transparent)] blur-2xl"
            />
            <h2 className="relative text-[30px] font-semibold tracking-[-0.025em] text-balance text-fg-strong sm:text-[38px]">
              Spend your next incident fixing, not searching.
            </h2>
            <p className="relative mx-auto mt-3 max-w-[520px] text-[16px] leading-relaxed text-muted">
              Connect your runbooks, GitHub and Google Cloud, and start your first evaluation in
              minutes.
            </p>
            <div className="relative mt-8 flex flex-wrap justify-center gap-3">
              <Link href="/signup" className="btn btn-primary btn-lg">
                Create your workspace
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <Link href="/login" className="btn btn-outline btn-lg">
                Log in
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="relative border-t border-line">
        <div className="mx-auto flex max-w-[1120px] flex-col gap-6 px-4 py-10 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div>
            <Link href="/" className="flex items-center gap-2">
              <Image src="/vigil.svg" alt="" width={20} height={20} className="h-5 w-5" />
              <span className="text-[14.5px] font-semibold text-fg-strong">Vigil</span>
            </Link>
            <p className="mt-2 text-[13px] text-subtle">
              Deployment failure evaluation, grounded in your runbooks.
            </p>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13.5px] text-muted">
            <Link href="/#features" className="hover:text-fg-strong">
              Features
            </Link>
            <Link href="/#security" className="hover:text-fg-strong">
              Security
            </Link>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 hover:text-fg-strong"
            >
              <GitHubIcon className="h-4 w-4" />
              GitHub
            </a>
            <Link href="/login" className="hover:text-fg-strong">
              Log in
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
