-- Links incidents to the service they are about. Safe to run more than once, so it can be
-- applied on its own ahead of the earlier pending migrations.
ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "service_id" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "incidents" ADD CONSTRAINT "incidents_service_id_ops_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."ops_services"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
