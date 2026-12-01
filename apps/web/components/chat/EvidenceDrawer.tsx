"use client";

import { useEffect, useState, type ReactNode } from "react";
import { BookOpen, ExternalLink, Radio, RefreshCw, ScrollText, Search, X } from "lucide-react";
import { CopyButton } from "@/components/ui/CopyButton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select, TextInput } from "@/components/ui/form";
import { Notice } from "@/components/ui/Notice";
import { SegmentedControl, type SegmentOption } from "@/components/ui/SegmentedControl";
import { fetchServiceLogs, listDeploys, listServices, type DeployRow } from "@/lib/api";
import { formatRelativeTime } from "@/lib/format";
import type { Citation, LogLevel, ServiceLogEntry } from "@/types/vigil";

type Tab = "all" | "sources" | "logs" | "deploys";
type Range = "live" | "15m" | "1h" | "6h";

const TABS: { id: Tab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "sources", label: "Sources" },
  { id: "logs", label: "Logs" },
  { id: "deploys", label: "Deploys" },
];

const RANGE_OPTIONS: SegmentOption<Range>[] = [
  { value: "live", label: "Live", icon: Radio, activeClassName: "bg-emerald-500/15 text-emerald-300" },
  { value: "15m", label: "15m" },
  { value: "1h", label: "1h" },
  { value: "6h", label: "6h" },
];

const RANGE_MINUTES: Record<Exclude<Range, "live">, number> = { "15m": 15, "1h": 60, "6h": 360 };

const LEVEL_STYLE: Record<LogLevel, { bar: string; text: string }> = {
  fatal: { bar: "bg-rose-500", text: "text-rose-300" },
  error: { bar: "bg-rose-400/80", text: "text-rose-300" },
  warn: { bar: "bg-amber-400/80", text: "text-amber-300" },
  info: { bar: "bg-white/20", text: "text-muted" },
  debug: { bar: "bg-white/10", text: "text-subtle" },
};

const LIVE_POLL_MS = 6000;
const ROW = "rounded-xl border border-line bg-white/[0.02] px-3.5 py-3";

// ─── Data ────────────────────────────────────────────────────────────

interface LogFilters {
  service: string;
  range: Range;
  level: LogLevel | "";
  keyword: string;
}

/** "Live" asks for the latest entries; the other ranges end now. */
function toLogQuery({ service, range, level, keyword }: LogFilters) {
  const query = { service, level: level || undefined, keyword: keyword.trim() || undefined };
  if (range === "live") return { ...query, limit: 30 };

  const now = Date.now();
  return {
    ...query,
    startTime: new Date(now - RANGE_MINUTES[range] * 60_000).toISOString(),
    endTime: new Date(now).toISOString(),
    limit: 50,
  };
}

/** Logs for the filters. Refetches when they change and polls while "Live" is selected. */
function useServiceLogs({ service, range, level, keyword }: LogFilters) {
  const [logs, setLogs] = useState<ServiceLogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);

  useEffect(() => {
    if (!service) return;
    let cancelled = false;

    const load = async () => {
      try {
        const entries = await fetchServiceLogs(toLogQuery({ service, range, level, keyword }));
        if (cancelled) return;
        setLogs(entries);
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Couldn't load logs.");
      } finally {
        if (!cancelled) setRefreshing(false);
      }
    };

    // Wait for typing to pause before querying Cloud Logging.
    const firstLoad = setTimeout(load, 300);
    const poll = range === "live" ? setInterval(load, LIVE_POLL_MS) : undefined;
    return () => {
      cancelled = true;
      clearTimeout(firstLoad);
      clearInterval(poll);
    };
  }, [service, range, level, keyword, refreshCount]);

  const refresh = () => {
    setRefreshing(true);
    setRefreshCount((n) => n + 1);
  };

  return { logs, error, refreshing, refresh };
}

/** Registered service names and recent deploys, loaded once when the drawer opens. */
function useOpsData() {
  const [services, setServices] = useState<string[]>([]);
  const [deploys, setDeploys] = useState<DeployRow[]>([]);

  useEffect(() => {
    listServices()
      .then((rows) => setServices(rows.map((row) => row.name)))
      .catch(() => {});
    listDeploys()
      .then((rows) => setDeploys(rows.slice(0, 8)))
      .catch(() => {});
  }, []);

  return { services, deploys };
}

// ─── Rows ────────────────────────────────────────────────────────────

function SourceItem({ citation }: { citation: Citation }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <li className={ROW}>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[13px] font-medium text-fg-strong">{citation.title}</span>
        {citation.sourceUrl && (
          <a
            href={citation.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${citation.title}`}
            className="btn btn-ghost btn-icon btn-sm -my-1 -mr-1.5 h-7 w-7"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="mt-1.5 block w-full cursor-pointer border-l-2 border-accent/50 pl-2.5 text-left text-[12.5px] leading-relaxed text-muted"
      >
        <span className={expanded ? undefined : "line-clamp-2"}>{citation.snippet}</span>
      </button>
    </li>
  );
}

function toClockTimeWithSeconds(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function LogItem({ entry }: { entry: ServiceLogEntry }) {
  const [expanded, setExpanded] = useState(false);
  const style = LEVEL_STYLE[entry.level] ?? LEVEL_STYLE.info;
  return (
    <li className={`${ROW} relative overflow-hidden pl-4`}>
      <span className={`absolute inset-y-0 left-0 w-[3px] ${style.bar}`} aria-hidden="true" />
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="block w-full cursor-pointer text-left"
      >
        <span className="flex items-center justify-between font-mono text-[11.5px]">
          <span className="text-subtle">{toClockTimeWithSeconds(entry.timestamp)}</span>
          <span className={`font-medium uppercase ${style.text}`}>{entry.level}</span>
        </span>
        <span
          className={`mt-1 block text-[12.5px] leading-relaxed text-fg [overflow-wrap:anywhere] ${
            expanded ? "" : "line-clamp-2"
          }`}
        >
          {entry.message}
        </span>
      </button>
      {expanded && entry.traceId && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-field py-1 pr-1 pl-2.5">
          <span className="truncate font-mono text-[11px] text-subtle">{entry.traceId}</span>
          <CopyButton text={entry.traceId} label="Copy trace ID" showLabel={false} />
        </div>
      )}
    </li>
  );
}

/** The first line of the commit message, or what was deployed where. */
function deployTitle(deploy: DeployRow) {
  const message = deploy.message ?? deploy.configDiff?.message;
  return message?.split("\n")[0] || `Deploy to ${deploy.service}`;
}

function DeployItem({ deploy }: { deploy: DeployRow }) {
  const stats = deploy.configDiff?.stats;
  return (
    <li className={ROW}>
      <p className="text-[13px] leading-relaxed text-fg-strong [overflow-wrap:anywhere]">
        {deployTitle(deploy)}
      </p>
      <div className="mt-2 flex items-center justify-between gap-2 text-[12px] text-subtle">
        <span className="flex min-w-0 items-center gap-1">
          <code className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-fg">
            {deploy.sha.slice(0, 7)}
          </code>
          <CopyButton text={deploy.sha} label="Copy commit SHA" showLabel={false} />
          <span className="truncate">
            {deploy.author ?? "Unknown"} · {formatRelativeTime(deploy.deployedAt)}
          </span>
        </span>
        {stats && (
          <span className="shrink-0 font-mono text-[11.5px] tabular-nums">
            <span className="text-emerald-400">+{stats.additions ?? 0}</span>{" "}
            <span className="text-rose-400">−{stats.deletions ?? 0}</span>
          </span>
        )}
      </div>
    </li>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 flex items-center justify-between gap-2 px-0.5 text-[12px] font-medium text-subtle">
        <span className="truncate">{title}</span>
        <span className="tabular-nums">{count}</span>
      </h3>
      <ul className="space-y-2">{children}</ul>
    </section>
  );
}

// ─── Drawer ──────────────────────────────────────────────────────────

interface EvidenceDrawerProps {
  citations: Citation[];
  onClose: () => void;
}

/** Side panel with the evidence behind the answers: cited sources, service logs and recent deploys. */
export function EvidenceDrawer({ citations, onClose }: EvidenceDrawerProps) {
  const [tab, setTab] = useState<Tab>("all");
  const { services, deploys } = useOpsData();
  const [pickedService, setPickedService] = useState("");
  const [range, setRange] = useState<Range>("live");
  const [level, setLevel] = useState<LogLevel | "">("");
  const [keyword, setKeyword] = useState("");

  const service = pickedService || services[0] || "";
  const { logs, error, refreshing, refresh } = useServiceLogs({ service, range, level, keyword });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const counts: Record<Tab, number> = {
    all: citations.length + logs.length + deploys.length,
    sources: citations.length,
    logs: logs.length,
    deploys: deploys.length,
  };
  const shows = (section: Exclude<Tab, "all">) =>
    (tab === "all" || tab === section) && counts[section] > 0;

  return (
    <>
      <div
        className="dash-fade fixed inset-0 z-30 bg-black/50 backdrop-blur-[2px] lg:hidden"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        aria-label="Evidence"
        className="dash-slide fixed inset-y-0 right-0 z-40 flex w-full max-w-[380px] flex-col border-l border-line bg-sidebar lg:static lg:z-20 lg:w-[380px] lg:shrink-0"
      >
        <header className="flex h-[54px] shrink-0 items-center justify-between border-b border-line pr-2 pl-4">
          <h2 className="flex items-center gap-2 text-[13.5px] font-semibold text-fg-strong">
            Evidence
            {counts.all > 0 && (
              <span className="rounded-full bg-white/[0.07] px-2 py-0.5 text-[11px] font-medium text-muted tabular-nums">
                {counts.all}
              </span>
            )}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close evidence"
            className="btn btn-ghost btn-icon btn-sm"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <nav aria-label="Evidence type" className="flex shrink-0 gap-1 border-b border-line px-3 py-2">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              aria-pressed={tab === id}
              className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12.5px] font-medium transition-colors ${
                tab === id
                  ? "bg-white/[0.08] text-fg-strong"
                  : "text-subtle hover:bg-white/[0.04] hover:text-fg"
              }`}
            >
              {label}
              <span className="text-[11px] text-subtle tabular-nums">{counts[id]}</span>
            </button>
          ))}
        </nav>

        {tab === "logs" && (
          <div className="shrink-0 space-y-2.5 border-b border-line p-3">
            <div className="flex gap-2">
              <div className="min-w-0 flex-1">
                <Select
                  aria-label="Service"
                  value={service}
                  onChange={(e) => setPickedService(e.target.value)}
                  disabled={services.length === 0}
                  className="h-9"
                >
                  {services.length === 0 ? (
                    <option value="">No services yet</option>
                  ) : (
                    services.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))
                  )}
                </Select>
              </div>
              <button
                type="button"
                onClick={refresh}
                disabled={!service || refreshing}
                aria-label="Refresh logs"
                title="Refresh logs"
                className="btn btn-outline btn-icon shrink-0"
              >
                <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <SegmentedControl
                label="Time range"
                size="sm"
                options={RANGE_OPTIONS}
                value={range}
                onChange={setRange}
                className="flex-1"
              />
              <div className="w-[116px] shrink-0">
                <Select
                  aria-label="Log level"
                  value={level}
                  onChange={(e) => setLevel(e.target.value as LogLevel | "")}
                  className="h-9"
                >
                  <option value="">All levels</option>
                  <option value="fatal">Fatal</option>
                  <option value="error">Error</option>
                  <option value="warn">Warn</option>
                  <option value="info">Info</option>
                </Select>
              </div>
            </div>

            <TextInput
              icon={Search}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="Filter by keyword"
              aria-label="Filter logs by keyword"
              className="h-9"
            />

            {error && <Notice tone="error">{error}</Notice>}
          </div>
        )}

        <div className="dash-scroll flex-1 space-y-5 overflow-y-auto p-4">
          {counts[tab] === 0 &&
            (tab === "logs" ? (
              <EmptyState
                icon={ScrollText}
                title={service ? "No logs found" : "No services yet"}
                description={
                  service
                    ? "Nothing matches these filters in this time range."
                    : "Add a service to read its logs here."
                }
              />
            ) : (
              <EmptyState
                icon={BookOpen}
                title="No evidence yet"
                description="Runbook excerpts, live logs and recent deploys appear here as Vigil investigates."
              />
            ))}

          {shows("sources") && (
            <Section title="Sources" count={citations.length}>
              {citations.map((citation) => (
                <SourceItem key={citation.sourceId} citation={citation} />
              ))}
            </Section>
          )}

          {shows("logs") && (
            <Section title={`Logs · ${service}`} count={logs.length}>
              {logs.map((entry) => (
                <LogItem key={entry.id} entry={entry} />
              ))}
            </Section>
          )}

          {shows("deploys") && (
            <Section title="Recent deploys" count={deploys.length}>
              {deploys.map((deploy, i) => (
                <DeployItem key={`${deploy.sha}-${i}`} deploy={deploy} />
              ))}
            </Section>
          )}
        </div>
      </aside>
    </>
  );
}
