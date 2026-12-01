/** "just now", "5m ago", "3h ago", then a short date like "Nov 28". Lowercase, to read well after "Opened" or "Added". */
export function formatRelativeTime(time: number | string): string {
  const timestamp = typeof time === "number" ? time : new Date(time).getTime();
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** A short, readable incident ID, e.g. "INC-3F2A1C". */
export function formatIncidentId(id: string): string {
  return `INC-${id.slice(0, 6).toUpperCase()}`;
}

/** e.g. "14:05". */
export function formatClockTime(time: Date | string): string {
  return new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** e.g. "Nov 28, 14:05". */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
