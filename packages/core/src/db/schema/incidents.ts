import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { opsServices } from "./services";
import { orgs } from "./tenancy";

export const SEVERITIES = ["SEV-1", "SEV-2", "SEV-3"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const INCIDENT_STATUSES = [
  "investigating",
  "monitoring",
  "resolved",
] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

/** Who opened the incident: a person, or Vigil's log monitor (Spec 14). */
export const INCIDENT_SOURCES = ["manual", "log_monitor"] as const;
export type IncidentSource = (typeof INCIDENT_SOURCES)[number];

export const incidents = pgTable(
  "incidents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    /** LangGraph checkpoint thread */
    threadId: text("thread_id").notNull().unique(),
    title: text("title").notNull(),
    /** The service the incident is about, when known. */
    serviceId: uuid("service_id").references(() => opsServices.id, {
      onDelete: "set null",
    }),
    severity: text("severity", { enum: SEVERITIES }).notNull(),
    status: text("status", { enum: INCIDENT_STATUSES })
      .notNull()
      .default("investigating"),
    source: text("source", { enum: INCIDENT_SOURCES }).notNull().default("manual"),
    /** `log:<serviceId>` for automatic incidents. At most one unresolved incident per fingerprint. */
    fingerprint: text("fingerprint"),
    /** When the log monitor last saw errors for this incident. */
    lastSignalAt: timestamp("last_signal_at", { withTimezone: true }),
    openedBy: uuid("opened_by").references(() => user.id, {
      onDelete: "set null",
    }),
    openedAt: timestamp("opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("incidents_org_status_idx").on(t.orgId, t.status),
    uniqueIndex("incidents_open_fingerprint_uq")
      .on(t.orgId, t.fingerprint)
      .where(sql`status <> 'resolved'`),
  ]
);

export const INCIDENT_EVENT_KINDS = [
  "opened",
  "signal",
  "severity_raised",
  "quiet",
  "reactivated",
  "investigation_started",
  "investigation_finished",
  "investigation_failed",
  "investigation_skipped",
  "status_changed",
] as const;
export type IncidentEventKind = (typeof INCIDENT_EVENT_KINDS)[number];

/** An incident's timeline. Append-only: the app never updates or deletes rows. */
export const incidentEvents = pgTable(
  "incident_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    incidentId: uuid("incident_id")
      .notNull()
      .references(() => incidents.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: INCIDENT_EVENT_KINDS }).notNull(),
    /** The person who caused the event; null when Vigil did. */
    actorId: uuid("actor_id").references(() => user.id, { onDelete: "set null" }),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("incident_events_incident_created_idx").on(t.incidentId, t.createdAt)]
);

export type Incident = typeof incidents.$inferSelect;
export type NewIncident = typeof incidents.$inferInsert;
export type IncidentEvent = typeof incidentEvents.$inferSelect;
