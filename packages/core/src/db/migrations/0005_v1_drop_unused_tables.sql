-- IF EXISTS: some databases never had these tables, and the migration must still apply there.
ALTER TABLE IF EXISTS "action_log" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "approvals" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "audit_events" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "feedback" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "model_usage" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "ops_past_incidents" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "tenant_budgets" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE IF EXISTS "action_log" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "approvals" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "audit_events" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "feedback" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "model_usage" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "ops_past_incidents" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "tenant_budgets" CASCADE;--> statement-breakpoint
ALTER TABLE "conversation_messages" ALTER COLUMN "mode" SET DEFAULT 'incident';--> statement-breakpoint
ALTER TABLE "conversations" ALTER COLUMN "title" SET DEFAULT 'New evaluation';--> statement-breakpoint
ALTER TABLE "conversations" ALTER COLUMN "mode" SET DEFAULT 'incident';
