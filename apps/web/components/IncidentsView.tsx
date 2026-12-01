"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  CalendarClock,
  FileText,
  MessageSquare,
  Plus,
  SearchX,
  Server,
  Siren,
  type LucideIcon,
} from "lucide-react";
import { AgentTimelineTrace } from "@/components/chat/AgentTimelineTrace";
import { IncidentHypothesisPanel } from "@/components/chat/IncidentHypothesisPanel";
import { MarkdownProse } from "@/components/chat/MarkdownProse";
import { IncidentStatusButton } from "@/components/IncidentStatusButton";
import { Badge, SEVERITY_TONE } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { STATUS_INFO } from "@/components/ui/incidentStatus";
import { Notice } from "@/components/ui/Notice";
import { SegmentedControl, type SegmentOption } from "@/components/ui/SegmentedControl";
import { SEVERITY_OPTIONS } from "@/components/ui/severity";
import { SeverityGuide } from "@/components/ui/SeverityGuide";
import { SkeletonList } from "@/components/ui/SkeletonList";
import { listIncidents, type EvaluationResult, type IncidentRow, type IncidentStatus } from "@/lib/api";
import { formatDateTime, formatIncidentId, formatRelativeTime } from "@/lib/format";
import type { Severity } from "@/types/vigil";

type StatusFilter = "all" | "active" | "resolved";
type SeverityFilter = "all" | Severity;

const STATUS_FILTERS: SegmentOption<StatusFilter>[] = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "resolved", label: "Resolved" },
];

const SEVERITY_FILTERS: SegmentOption<SeverityFilter>[] = [{ value: "all", label: "All" }, ...SEVERITY_OPTIONS];

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function isActive(incident: IncidentRow) {
  return incident.status !== "resolved";
}

function openedThisWeek(incident: IncidentRow) {
  return Date.now() - new Date(incident.openedAt).getTime() < WEEK_MS;
}

function matchesFilters(incident: IncidentRow, status: StatusFilter, severity: SeverityFilter) {
  const statusMatches = status === "all" || (status === "active") === isActive(incident);
  return statusMatches && (severity === "all" || incident.severity === severity);
}

/** The org's incidents, newest first. Reloads when a new evaluation arrives; null until loaded. */
function useIncidents(latest: EvaluationResult | null) {
  const [incidents, setIncidents] = useState<IncidentRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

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
      });
    return () => {
      active = false;
    };
  }, [latest, attempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  /** Swaps in an incident the server just updated. */
  const replace = (updated: IncidentRow) => {
    setIncidents((rows) => rows?.map((row) => (row.id === updated.id ? updated : row)) ?? rows);
  };

  return { incidents, error, retry, replace };
}

// ─── Pieces ──────────────────────────────────────────────────────────

interface StatTileProps {
  label: string;
  value: number;
  icon: LucideIcon;
  /** Tints the icon red, for counts that need attention. */
  alert?: boolean;
}

function StatTile({ label, value, icon: Icon, alert }: StatTileProps) {
  return (
    <div className="card flex items-center gap-3.5 px-4 py-4">
      <span className={`icon-tile ${alert ? "border-rose-500/30 bg-rose-500/10 text-rose-300" : ""}`}>
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <p className="text-[22px] leading-none font-semibold text-fg-strong tabular-nums">{value}</p>
        <p className="mt-1.5 truncate text-[12.5px] text-subtle">{label}</p>
      </div>
    </div>
  );
}

function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-[12px] font-medium text-subtle">{label}</span>
      {children}
    </div>
  );
}

interface IncidentItemProps {
  incident: IncidentRow;
  onOpenConversation: (conversationId: string) => void;
  onChange: (incident: IncidentRow) => void;
  onError: (message: string) => void;
}

function IncidentItem({ incident, onOpenConversation, onChange, onError }: IncidentItemProps) {
  const status = STATUS_INFO[incident.status];
  const { conversationId } = incident;

  return (
    <li className="flex items-start gap-3.5 px-5 py-4">
      <Badge tone={SEVERITY_TONE[incident.severity]} mono className="mt-0.5">
        {incident.severity}
      </Badge>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
          <h3 className="min-w-0 flex-1 text-[13.5px] leading-snug font-medium text-fg-strong [overflow-wrap:anywhere]">
            {incident.title}
          </h3>
          <Badge tone={status.tone} icon={status.icon}>
            {status.label}
          </Badge>
        </div>

        <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-subtle">
          <span className="font-mono">{formatIncidentId(incident.id)}</span>
          {incident.serviceName && (
            <>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1">
                <Server className="h-3 w-3" />
                {incident.serviceName}
              </span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <time dateTime={incident.openedAt} title={formatDateTime(incident.openedAt)}>
            Opened {formatRelativeTime(incident.openedAt)}
          </time>
          {incident.resolvedAt && (
            <>
              <span aria-hidden="true">·</span>
              <time dateTime={incident.resolvedAt} title={formatDateTime(incident.resolvedAt)}>
                Resolved {formatRelativeTime(incident.resolvedAt)}
              </time>
            </>
          )}
        </p>

        <div className="mt-2.5 -ml-2.5 flex flex-wrap items-center gap-1">
          {conversationId && (
            <button
              type="button"
              onClick={() => onOpenConversation(conversationId)}
              className="btn btn-ghost btn-sm"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              Open chat
            </button>
          )}
          <IncidentStatusButton incident={incident} onChange={onChange} onError={onError} />
        </div>
      </div>
    </li>
  );
}

function LatestEvaluation({ result }: { result: EvaluationResult }) {
  const { incident } = result;
  return (
    <Card
      title="Latest evaluation"
      description={incident.title}
      icon={FileText}
      actions={
        <Badge tone={SEVERITY_TONE[incident.severity]} mono>
          {incident.severity}
        </Badge>
      }
    >
      {result.timeline.length > 0 && <AgentTimelineTrace timeline={result.timeline} />}
      <MarkdownProse content={result.answer} />
      <IncidentHypothesisPanel hypotheses={result.hypotheses} suggestedFixes={result.suggestedFixes} />
    </Card>
  );
}

function StatusGuide() {
  return (
    <Card title="Statuses" description="Where an incident is in its lifecycle." icon={Activity}>
      <dl className="space-y-4">
        {(Object.keys(STATUS_INFO) as IncidentStatus[]).map((status) => {
          const info = STATUS_INFO[status];
          return (
            <div key={status}>
              <dt>
                <Badge tone={info.tone} icon={info.icon}>
                  {info.label}
                </Badge>
              </dt>
              <dd className="mt-1.5 text-[12.5px] leading-relaxed text-subtle">{info.meaning}</dd>
            </div>
          );
        })}
      </dl>
    </Card>
  );
}

// ─── View ────────────────────────────────────────────────────────────

interface IncidentsViewProps {
  /** The evaluation just run from "New incident"; its full results are shown on top. */
  latest: EvaluationResult | null;
  onNewIncident: () => void;
  onOpenConversation: (conversationId: string) => void;
  /** Called after an incident's status changes here, so other views can catch up. */
  onIncidentChange: (incident: IncidentRow) => void;
}

/** Every incident with its severity and status, plus a guide to what those mean. */
export function IncidentsView({ latest, onNewIncident, onOpenConversation, onIncidentChange }: IncidentsViewProps) {
  const { incidents, error, retry, replace } = useIncidents(latest);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>("all");
  const [actionError, setActionError] = useState<string | null>(null);

  // Show a just-created incident before the reload finishes.
  const all =
    incidents && latest && !incidents.some((i) => i.id === latest.incident.id)
      ? [latest.incident, ...incidents]
      : incidents;
  const visible = (all ?? []).filter((i) => matchesFilters(i, statusFilter, severityFilter));
  const active = (all ?? []).filter(isActive);
  const activeSev1 = active.filter((i) => i.severity === "SEV-1").length;

  const handleStatusChange = (updated: IncidentRow) => {
    setActionError(null);
    replace(updated);
    onIncidentChange(updated);
  };

  const clearFilters = () => {
    setStatusFilter("all");
    setSeverityFilter("all");
  };

  const newIncidentButton = (
    <button type="button" onClick={onNewIncident} className="btn btn-primary">
      <Plus className="h-4 w-4" />
      New incident
    </button>
  );

  return (
    <div className="space-y-5">
      {all && all.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-3">
          <StatTile label="Active incidents" value={active.length} icon={Activity} />
          <StatTile label="Active SEV-1" value={activeSev1} icon={Siren} alert={activeSev1 > 0} />
          <StatTile label="Opened this week" value={all.filter(openedThisWeek).length} icon={CalendarClock} />
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-5">
          {latest && <LatestEvaluation result={latest} />}

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <FilterGroup label="Status">
              <SegmentedControl
                label="Status"
                size="sm"
                options={STATUS_FILTERS}
                value={statusFilter}
                onChange={setStatusFilter}
              />
            </FilterGroup>
            <FilterGroup label="Severity">
              <SegmentedControl
                label="Severity"
                size="sm"
                options={SEVERITY_FILTERS}
                value={severityFilter}
                onChange={setSeverityFilter}
              />
            </FilterGroup>
            <div className="ml-auto">{newIncidentButton}</div>
          </div>

          {error && (
            <Notice tone="error">
              {error}{" "}
              <button type="button" onClick={retry} className="cursor-pointer font-medium underline underline-offset-2">
                Try again
              </button>
            </Notice>
          )}
          {actionError && (
            <Notice tone="error" onDismiss={() => setActionError(null)}>
              {actionError}
            </Notice>
          )}

          {all === null ? (
            !error && (
              <div className="card overflow-hidden">
                <SkeletonList label="Loading incidents" />
              </div>
            )
          ) : (
            <div className="card overflow-hidden">
              {all.length === 0 ? (
                <EmptyState
                  icon={Siren}
                  title="No incidents yet"
                  description="Declare an incident, or describe a failure in the chat, and Vigil will evaluate it."
                  action={newIncidentButton}
                />
              ) : visible.length === 0 ? (
                <EmptyState
                  icon={SearchX}
                  title="No incidents match these filters"
                  description="Try another status or severity."
                  action={
                    <button type="button" onClick={clearFilters} className="btn btn-outline">
                      Clear filters
                    </button>
                  }
                />
              ) : (
                <ul className="divide-y divide-line">
                  {visible.map((incident) => (
                    <IncidentItem
                      key={incident.id}
                      incident={incident}
                      onOpenConversation={onOpenConversation}
                      onChange={handleStatusChange}
                      onError={setActionError}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <aside aria-label="What severities and statuses mean" className="space-y-5">
          <SeverityGuide />
          <StatusGuide />
        </aside>
      </div>
    </div>
  );
}
