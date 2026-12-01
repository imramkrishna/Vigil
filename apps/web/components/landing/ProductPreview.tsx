import Image from "next/image";
import {
  BookOpen,
  CircleCheck,
  GitBranch,
  ScrollText,
  ShieldCheck,
  Wrench,
  type LucideIcon,
} from "lucide-react";

/**
 * Static mock of an evaluation in the Vigil console, shown on the landing page.
 * The data is illustrative and labelled as such below the window.
 */

const STEPS: { icon: LucideIcon; text: string }[] = [
  { icon: GitBranch, text: "Compared deploy a41f9c2 with the previous revision" },
  { icon: ScrollText, text: "Read 1,284 Cloud Run log lines from the last 15 min" },
  { icon: BookOpen, text: "Matched the “Database connection limits” runbook" },
  { icon: ShieldCheck, text: "Checked every claim against its source" },
];

const CAUSES = [
  { cause: "Connection pool exceeds the Cloud SQL limit", confidence: 92 },
  { cause: "Cold starts after the min-instances change", confidence: 41 },
  { cause: "Slow checkout query holding row locks", confidence: 18 },
];

const SOURCES = ["deploy a41f9c2", "cloud run logs", "runbook p.4"];

export function ProductPreview() {
  return (
    <figure className="relative mx-auto w-full max-w-[1040px]">
      {/* Warm glow under the window */}
      <div
        aria-hidden="true"
        className="absolute -inset-x-10 -top-10 bottom-10 -z-10 rounded-[48px] bg-[radial-gradient(60%_60%_at_50%_30%,rgb(229_107_78/0.22),transparent)] blur-2xl"
      />

      <div className="glass overflow-hidden rounded-2xl text-left">
        {/* Window chrome */}
        <div className="flex items-center gap-3 border-b border-line bg-white/[0.02] px-4 py-3">
          <div className="flex gap-1.5" aria-hidden="true">
            <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
            <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
            <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
          </div>
          <span className="truncate text-[13px] font-medium text-fg">
            checkout-api · 502 errors after deploy
          </span>
          <span className="ml-auto rounded-full bg-rose-500/12 px-2 py-0.5 font-mono text-[11px] font-medium text-rose-300">
            SEV-1
          </span>
        </div>

        <div className="grid lg:grid-cols-[1.15fr_1fr]">
          {/* Conversation */}
          <div className="space-y-5 border-line p-5 sm:p-6 lg:border-r">
            <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-raised px-4 py-2.5 text-[13.5px] leading-relaxed text-fg">
              checkout-api started returning 502s right after this morning&apos;s deploy. What changed?
            </div>

            <div className="flex gap-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line bg-white/[0.04]">
                <Image src="/vigil.svg" alt="" width={16} height={16} className="h-4 w-4" />
              </span>
              <div className="min-w-0 space-y-3">
                <ol className="space-y-1.5">
                  {STEPS.map(({ icon: Icon, text }) => (
                    <li key={text} className="flex items-start gap-2 text-[12.5px] text-subtle">
                      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-fg" aria-hidden="true" />
                      <span>{text}</span>
                    </li>
                  ))}
                </ol>
                <p className="text-[13.5px] leading-relaxed text-fg">
                  The 502s began 40 seconds after{" "}
                  <code className="rounded bg-white/[0.06] px-1 font-mono text-[12.5px]">a41f9c2</code>{" "}
                  raised <code className="rounded bg-white/[0.06] px-1 font-mono text-[12.5px]">DB_POOL_SIZE</code>{" "}
                  from 20 to 80. Cloud SQL allows 100 connections, so new instances fail health
                  checks while they wait for one.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {SOURCES.map((source, i) => (
                    <span
                      key={source}
                      className="inline-flex items-center gap-1.5 rounded-full border border-line bg-white/[0.03] px-2.5 py-0.5 text-[11.5px] text-muted"
                    >
                      <span className="font-mono text-[10.5px] text-subtle">{i + 1}</span>
                      {source}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Findings */}
          <div className="space-y-4 border-t border-line p-5 sm:p-6 lg:border-t-0">
            <div>
              <div className="mb-3 flex items-center justify-between">
                <span className="text-[12.5px] font-medium text-fg">Likely causes</span>
                <span className="text-[11.5px] text-subtle">3 ranked</span>
              </div>
              <ol className="space-y-3">
                {CAUSES.map((c, i) => (
                  <li key={c.cause}>
                    <div className="flex items-start justify-between gap-3 text-[12.5px]">
                      <span className="text-fg">
                        <span className="mr-1.5 font-mono text-subtle">{i + 1}.</span>
                        {c.cause}
                      </span>
                      <span className="font-mono tabular-nums text-muted">{c.confidence}%</span>
                    </div>
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        className={`h-full rounded-full ${
                          i === 0 ? "bg-gradient-to-r from-glow to-accent" : "bg-white/20"
                        }`}
                        style={{ width: `${c.confidence}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            </div>

            <div className="rounded-xl border border-line border-l-2 border-l-accent bg-white/[0.02] p-3.5">
              <div className="flex items-center gap-2">
                <Wrench className="h-3.5 w-3.5 text-accent-fg" aria-hidden="true" />
                <span className="text-[12.5px] font-medium text-fg">Roll back to the previous revision</span>
                <span className="ml-auto rounded-full bg-rose-500/12 px-1.5 py-px font-mono text-[10.5px] font-medium text-rose-300">
                  P0
                </span>
              </div>
              <pre className="dash-scroll mt-2.5 overflow-x-auto rounded-lg bg-black/40 p-3 font-mono text-[11.5px] leading-relaxed text-muted">
                {"gcloud run services update-traffic checkout-api \\\n  --to-revisions=checkout-api-00041=100"}
              </pre>
            </div>

            <div className="flex items-center gap-2 text-[12px] text-subtle">
              <CircleCheck className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              Every claim is cited · High confidence
            </div>
          </div>
        </div>
      </div>

      <figcaption className="mt-3 text-center text-[12px] text-subtle">
        Illustrative example of a Vigil evaluation
      </figcaption>
    </figure>
  );
}
