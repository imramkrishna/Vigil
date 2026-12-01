import type { Severity } from "@/types/vigil";
import type { SegmentOption } from "./SegmentedControl";

export const SEVERITY_OPTIONS: SegmentOption<Severity>[] = [
  { value: "SEV-1", label: "SEV-1", activeClassName: "bg-rose-500/20 text-rose-200" },
  { value: "SEV-2", label: "SEV-2", activeClassName: "bg-amber-500/20 text-amber-200" },
  { value: "SEV-3", label: "SEV-3" },
];

interface SeverityInfo {
  label: string;
  /** What the level means, in one sentence. */
  summary: string;
  examples: string;
  /** How quickly the team is expected to respond. */
  response: string;
}

/** What each severity level means. SEV-1 is the most serious. */
export const SEVERITY_INFO: Record<Severity, SeverityInfo> = {
  "SEV-1": {
    label: "Critical",
    summary: "Customers are blocked or data is at risk.",
    examples: "the site or checkout is down, data loss, a security breach.",
    response: "Respond immediately, at any hour.",
  },
  "SEV-2": {
    label: "Major",
    summary: "An important feature is broken or slow for many users.",
    examples: "elevated 5xx errors, payments failing in one region.",
    response: "Respond within a few hours.",
  },
  "SEV-3": {
    label: "Minor",
    summary: "Limited impact, with a workaround and no immediate risk.",
    examples: "a non-critical page is broken, background jobs are slow.",
    response: "Fix during working hours.",
  },
};
