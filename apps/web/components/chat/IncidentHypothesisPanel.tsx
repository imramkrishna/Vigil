import { Lightbulb, Wrench } from "lucide-react";
import { Badge, PRIORITY_TONE } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { CopyButton } from "@/components/ui/CopyButton";
import type { Hypothesis, SuggestedFix } from "@/types/vigil";

/** Confidence as a whole percentage. Older responses already send 0–100. */
function toPercent(confidence: number) {
  return Math.round(confidence <= 1 ? confidence * 100 : confidence);
}

function barColor(percent: number) {
  if (percent >= 75) return "bg-accent";
  if (percent >= 50) return "bg-amber-400/80";
  return "bg-white/25";
}

function HypothesisRow({ hypothesis, rank }: { hypothesis: Hypothesis; rank: number }) {
  const percent = toPercent(hypothesis.confidence);
  return (
    <div className="flex gap-2.5 px-5 py-4">
      <span
        className={`mt-px w-5 shrink-0 font-mono text-[12px] ${rank === 1 ? "text-accent-fg" : "text-subtle"}`}
      >
        {rank}.
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-4">
          <p className="text-[13.5px] leading-snug font-medium text-fg-strong">{hypothesis.cause}</p>
          <span className="shrink-0 font-mono text-[12px] text-muted tabular-nums">{percent}%</span>
        </div>
        <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-white/[0.06]" aria-hidden="true">
          <div className={`h-full rounded-full ${barColor(percent)}`} style={{ width: `${percent}%` }} />
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-subtle">{hypothesis.evidence}</p>
      </div>
    </div>
  );
}

function FixRow({ fix }: { fix: SuggestedFix }) {
  return (
    <div className="space-y-2.5 px-5 py-4">
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-[13.5px] font-medium text-fg-strong">{fix.title}</h3>
        <Badge tone={PRIORITY_TONE[fix.priority]} mono>
          {fix.priority}
        </Badge>
      </div>
      <p className="text-[13px] leading-relaxed text-muted">{fix.description}</p>
      {fix.commandOrPatch && (
        <div className="overflow-hidden rounded-lg border border-line bg-field">
          <div className="flex items-center justify-between border-b border-line py-1 pr-1 pl-3">
            <span className="font-mono text-[11px] text-subtle">Command / patch</span>
            <CopyButton text={fix.commandOrPatch} />
          </div>
          <pre className="dash-scroll overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-fg">
            {fix.commandOrPatch}
          </pre>
        </div>
      )}
    </div>
  );
}

interface IncidentHypothesisPanelProps {
  hypotheses?: Hypothesis[];
  suggestedFixes?: SuggestedFix[];
}

/** Ranked root causes and the fixes Vigil suggests. Renders nothing when there are neither. */
export function IncidentHypothesisPanel({
  hypotheses = [],
  suggestedFixes = [],
}: IncidentHypothesisPanelProps) {
  if (hypotheses.length === 0 && suggestedFixes.length === 0) return null;

  return (
    <div className="mt-4 space-y-3">
      {hypotheses.length > 0 && (
        <Card
          title="Root-cause hypotheses"
          icon={Lightbulb}
          actions={<span className="text-[12px] text-subtle">{hypotheses.length} ranked</span>}
          bodyClassName="divide-y divide-line"
        >
          {hypotheses.map((hypothesis, i) => (
            <HypothesisRow key={i} hypothesis={hypothesis} rank={i + 1} />
          ))}
        </Card>
      )}

      {suggestedFixes.length > 0 && (
        <Card
          title="Suggested fixes"
          icon={Wrench}
          actions={
            <span className="text-[12px] text-subtle">
              {suggestedFixes.length} {suggestedFixes.length === 1 ? "fix" : "fixes"}
            </span>
          }
          bodyClassName="divide-y divide-line"
        >
          {suggestedFixes.map((fix, i) => (
            <FixRow key={i} fix={fix} />
          ))}
        </Card>
      )}
    </div>
  );
}
