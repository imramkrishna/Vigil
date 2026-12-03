-- Spec 14: opt-in log monitoring per service. Safe to run more than once.
ALTER TABLE "ops_services" ADD COLUMN IF NOT EXISTS "monitoring_enabled" boolean DEFAULT false NOT NULL;
