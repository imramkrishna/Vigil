import { ChevronRight, CircleCheck, Terminal } from "lucide-react";

/** The step the graph records after its tool calls, e.g. "Called tools: getRecentDeploys, fetchLogs". */
const TOOL_CALLS = /^Called tools: (.+)$/;

function Step({ text }: { text: string }) {
  const called = text.match(TOOL_CALLS)?.[1];
  const tools = called && called !== "none" ? called.split(", ") : null;
  const Icon = tools ? Terminal : CircleCheck;

  return (
    <li className="flex items-start gap-2.5 text-[12.5px] leading-relaxed text-muted">
      <Icon className="mt-[3px] h-3.5 w-3.5 shrink-0 text-subtle" />
      {tools ? (
        <span className="flex flex-wrap items-center gap-1.5">
          Called
          {tools.map((tool) => (
            <code
              key={tool}
              className="rounded bg-white/[0.06] px-1.5 py-px font-mono text-[11.5px] text-fg"
            >
              {tool}
            </code>
          ))}
        </span>
      ) : (
        <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
      )}
    </li>
  );
}

/** Collapsed list of the steps the agent ran for an answer. */
export function AgentTimelineTrace({ timeline }: { timeline: string[] }) {
  return (
    <details className="group mb-3">
      <summary className="-ml-2 flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] font-medium text-subtle transition-colors hover:bg-white/[0.04] hover:text-fg [&::-webkit-details-marker]:hidden">
        Ran {timeline.length} {timeline.length === 1 ? "step" : "steps"}
        <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
      </summary>
      <ol className="dash-rise mt-1.5 ml-1.5 space-y-2 border-l border-line py-1 pl-3.5">
        {timeline.map((step, i) => (
          <Step key={i} text={step} />
        ))}
      </ol>
    </details>
  );
}
