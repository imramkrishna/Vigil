import { createTierModels } from "@vigil/core";
import { AGENT_SYSTEM_PROMPT } from "../systemPrompts";
import { createVigilTools } from "../tools";
import type { VigilStateType, VigilUpdateType } from "../state";

/** Which service to investigate, or the registered ones to choose from. */
function serviceLine({ serviceName, knownServices }: VigilStateType): string | null {
  if (serviceName) return `Service: ${serviceName}`;
  if (knownServices.length > 0) return `Registered services: ${knownServices.join(", ")}`;
  return null;
}

/**
 * Decides which tools (if any) to call next. When it calls none, the graph
 * moves on to failure evaluation and fix generation with the evidence gathered.
 */
export async function agent(state: VigilStateType): Promise<VigilUpdateType> {
  const { tools } = createVigilTools(state.orgId);
  const { primary, fallback } = createTierModels("fast", {
    orgId: state.orgId,
    graph: "incident",
    threadId: state.threadId,
    node: "agent",
  });

  const model = primary
    .bindTools(tools)
    .withFallbacks({ fallbacks: [fallback.bindTools(tools)] });

  const seed = [
    state.severity ? `Severity: ${state.severity}` : null,
    serviceLine(state),
    `Failure / Request: ${state.query}`,
  ]
    .filter(Boolean)
    .join("\n");

  const response = await model.invoke([
    { role: "system", content: AGENT_SYSTEM_PROMPT },
    { role: "user", content: seed },
    ...state.messages,
  ]);

  return { messages: [response] };
}
