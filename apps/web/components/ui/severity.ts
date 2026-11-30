import type { Severity } from "@/types/vigil";
import type { SegmentOption } from "./SegmentedControl";

export const SEVERITY_OPTIONS: SegmentOption<Severity>[] = [
  { value: "SEV-1", label: "SEV-1", activeClassName: "bg-rose-500/20 text-rose-200" },
  { value: "SEV-2", label: "SEV-2", activeClassName: "bg-amber-500/20 text-amber-200" },
  { value: "SEV-3", label: "SEV-3" },
];

export const SEVERITY_HINT: Record<Severity, string> = {
  "SEV-1": "Critical: customers are blocked or data is at risk.",
  "SEV-2": "Major: an important feature is degraded.",
  "SEV-3": "Minor: limited impact, no immediate risk.",
};
