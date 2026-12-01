"use client";

import { useState } from "react";
import { CircleCheck, LoaderCircle, RotateCcw } from "lucide-react";
import { updateIncidentStatus, type IncidentRow } from "@/lib/api";

interface IncidentStatusButtonProps {
  incident: IncidentRow;
  /** Receives the incident with its new status. */
  onChange: (incident: IncidentRow) => void;
  onError: (message: string) => void;
}

/** "Mark resolved" for an open incident, "Reopen" for a resolved one. */
export function IncidentStatusButton({ incident, onChange, onError }: IncidentStatusButtonProps) {
  const [saving, setSaving] = useState(false);
  const resolved = incident.status === "resolved";
  const Icon = saving ? LoaderCircle : resolved ? RotateCcw : CircleCheck;

  const toggle = async () => {
    setSaving(true);
    try {
      // Reopening returns the incident to monitoring: it has already been evaluated.
      onChange(await updateIncidentStatus(incident.id, resolved ? "monitoring" : "resolved"));
    } catch (err) {
      onError(err instanceof Error ? err.message : "Couldn't update the incident.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={saving}
      className={`btn btn-sm ${resolved ? "btn-ghost" : "btn-outline"}`}
    >
      <Icon className={`h-3.5 w-3.5 ${saving ? "animate-spin" : resolved ? "" : "text-emerald-300"}`} />
      {resolved ? "Reopen" : "Mark resolved"}
    </button>
  );
}
