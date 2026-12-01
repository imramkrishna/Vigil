import { Activity, CircleCheck, Search, type LucideIcon } from "lucide-react";
import type { IncidentStatus } from "@/lib/api";
import type { BadgeTone } from "./Badge";

interface StatusInfo {
  label: string;
  /** What the status means, in one sentence. */
  meaning: string;
  tone: BadgeTone;
  icon: LucideIcon;
}

/** How each incident status is shown and explained. */
export const STATUS_INFO: Record<IncidentStatus, StatusInfo> = {
  investigating: {
    label: "Investigating",
    meaning: "Vigil is evaluating the failure.",
    tone: "warning",
    icon: Search,
  },
  monitoring: {
    label: "Monitoring",
    meaning: "The evaluation is done. Watch the service until it recovers, then mark it resolved.",
    tone: "accent",
    icon: Activity,
  },
  resolved: {
    label: "Resolved",
    meaning: "The failure is fixed and the incident is closed. Reopen it if it comes back.",
    tone: "success",
    icon: CircleCheck,
  },
};
