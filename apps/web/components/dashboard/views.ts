import { BookOpen, History, Server, Settings, Siren, type LucideIcon } from "lucide-react";

export type TabId = "ask" | "history" | "incident" | "services" | "ops" | "settings";

interface ViewInfo {
  title: string;
  description: string;
  icon: LucideIcon;
  /** A wider page, for views with a side column. */
  wide?: boolean;
}

/** Every dashboard view except the chat. */
export const VIEWS: Record<Exclude<TabId, "ask">, ViewInfo> = {
  history: { title: "History", description: "Your past evaluations, newest first.", icon: History },
  incident: {
    title: "Incidents",
    description: "Every failure Vigil has evaluated, by severity and status.",
    icon: Siren,
    wide: true,
  },
  services: {
    title: "Services",
    description: "Where each service's logs and code live. Vigil reads them when it evaluates a failure.",
    icon: Server,
  },
  ops: {
    title: "Runbooks",
    description: "PDF runbooks Vigil searches when it evaluates a failure.",
    icon: BookOpen,
  },
  settings: { title: "Settings", description: "Your profile and connected accounts.", icon: Settings },
};

/** The views in the sidebar's main navigation, in order. Settings sits in its footer. */
export const NAV_TABS = ["history", "incident", "services", "ops"] as const;

/** Every tab, for validating `?tab=` links. */
export const TABS: TabId[] = ["ask", ...NAV_TABS, "settings"];
