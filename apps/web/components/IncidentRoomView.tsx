"use client";

import { useEffect, useState } from "react";
import { CircleCheck, FileText, ListChecks, Plus, Siren } from "lucide-react";
import { IncidentHypothesisPanel } from "@/components/chat/IncidentHypothesisPanel";
import { MarkdownProse } from "@/components/chat/MarkdownProse";
import { Badge, SEVERITY_TONE } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Notice } from "@/components/ui/Notice";
import { VigilLoader } from "@/components/VigilLoader";
import { listIncidents, type EvaluationResult, type IncidentRow } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

const STAGES = ["Detected", "Evaluating", "Monitoring", "Resolved"];

const CURRENT_STAGE: Record<IncidentRow["status"], number> = {
  investigating: 1,
  monitoring: 2,
  resolved: 3,
};

interface IncidentRoomViewProps {
  /** The evaluation just run in this session; its full results are shown. */
  latest: EvaluationResult | null;
  onNewIncident: () => void;
}

export function IncidentRoomView({ latest, onNewIncident }: IncidentRoomViewProps) {
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(latest?.incident.id ?? null);

  // Select a newly created incident as soon as it arrives.
  const [seenLatestId, setSeenLatestId] = useState(latest?.incident.id ?? null);
  if (latest && latest.incident.id !== seenLatestId) {
    setSeenLatestId(latest.incident.id);
    setSelectedId(latest.incident.id);
  }

  useEffect(() => {
    let active = true;
    listIncidents()
      .then((rows) => {
        if (!active) return;
        setIncidents(rows);
        setError(null);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Couldn't load incidents.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [latest]);

  const all =
    latest && !incidents.some((i) => i.id === latest.incident.id)
      ? [latest.incident, ...incidents]
      : incidents;
  const selected = all.find((i) => i.id === selectedId) ?? all[0] ?? null;
  const details = latest && selected?.id === latest.incident.id ? latest : null;

  if (loading && !selected) {
    return (
      <div className="card">
        <VigilLoader variant="section" label="Loading incidents…" />
      </div>
    );
  }
  if (error && !selected) return <Notice tone="error">{error}</Notice>;
  if (!selected) {
    return (
      <div className="card">
        <EmptyState
          icon={Siren}
          title="No incidents yet"
          description="Declare an incident, or describe a failure in the chat, and Vigil will evaluate it."
          action={
            <button type="button" onClick={onNewIncident} className="btn btn-primary">
              <Plus className="h-4 w-4" />
              New incident
            </button>
          }
        />
      </div>
    );
  }

  const stage = CURRENT_STAGE[selected.status];

  return (
    <div className="space-y-5">
      {all.length > 1 && (
        <div className="dash-scroll -mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          {all.slice(0, 8).map((incident) => {
            const active = incident.id === selected.id;
            return (
              <button
                key={incident.id}
                type="button"
                onClick={() => setSelectedId(incident.id)}
                aria-pressed={active}
                className={`flex max-w-[260px] shrink-0 cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-[12.5px] transition-colors ${
                  active
                    ? "border-line-strong bg-white/[0.08] text-fg-strong"
                    : "border-line text-muted hover:border-line-strong hover:text-fg"
                }`}
              >
                <Badge tone={SEVERITY_TONE[incident.severity]} mono>
                  {incident.severity}
                </Badge>
                <span className="truncate">{incident.title}</span>
              </button>
            );
          })}
        </div>
      )}

      <section className="card p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-subtle">
          <Badge tone={SEVERITY_TONE[selected.severity]} mono>
            {selected.severity}
          </Badge>
          <span className="font-mono">INC-{selected.id.slice(0, 6).toUpperCase()}</span>
          <span aria-hidden="true">·</span>
          <span>Opened {formatDateTime(selected.openedAt)}</span>
        </div>
        <h2 className="mt-2.5 text-[19px] font-semibold tracking-[-0.02em] text-fg-strong">
          {selected.title}
        </h2>

        <ol className="mt-6 grid grid-cols-2 gap-3 border-t border-line pt-5 sm:grid-cols-4">
          {STAGES.map((label, i) => {
            const done = i < stage || selected.status === "resolved";
            const current = !done && i === stage;
            return (
              <li key={label} className="flex items-center gap-2.5" aria-current={current ? "step" : undefined}>
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-medium ${
                    done
                      ? "bg-emerald-500/15 text-emerald-300"
                      : current
                        ? "bg-accent/20 text-accent-fg ring-1 ring-accent/50"
                        : "bg-white/[0.05] text-subtle"
                  }`}
                >
                  {done ? <CircleCheck className="h-3.5 w-3.5" /> : i + 1}
                </span>
                <span
                  className={`text-[13px] ${current ? "font-medium text-fg-strong" : done ? "text-muted" : "text-subtle"}`}
                >
                  {label}
                </span>
              </li>
            );
          })}
        </ol>
      </section>

      {details ? (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 space-y-5">
            <Card title="Summary" icon={FileText}>
              <MarkdownProse content={details.answer} />
            </Card>
            <IncidentHypothesisPanel
              hypotheses={details.hypotheses}
              suggestedFixes={details.suggestedFixes}
            />
          </div>
          {details.timeline.length > 0 && (
            <Card title="Investigation steps" icon={ListChecks} className="self-start">
              <ol className="space-y-2.5">
                {details.timeline.map((step, i) => (
                  <li key={i} className="flex gap-2.5 text-[13px] leading-relaxed text-muted">
                    <CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{step}</span>
                  </li>
                ))}
              </ol>
            </Card>
          )}
        </div>
      ) : (
        <Notice tone="info">
          Ranked causes and fixes appear here for incidents evaluated in this session. Earlier
          evaluations, with their full results, are in History.
        </Notice>
      )}
    </div>
  );
}
