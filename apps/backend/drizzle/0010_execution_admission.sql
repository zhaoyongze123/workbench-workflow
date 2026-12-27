ALTER TABLE "trigger_records"
  ADD COLUMN "workflow_version" integer,
  ADD COLUMN "slot_minute" bigint,
  ADD COLUMN "dispatch_started_at" timestamptz,
  ADD COLUMN "checked_at" timestamptz DEFAULT now() NOT NULL;
--> statement-breakpoint
CREATE INDEX "trigger_records_recovery_idx" ON "trigger_records" ("status", "checked_at");
--> statement-breakpoint
CREATE INDEX "trigger_records_admission_idx" ON "trigger_records" ("workflow_id", "status");
--> statement-breakpoint
ALTER TABLE "workflow_runs"
  ADD COLUMN "definition_snapshot" jsonb,
  ADD COLUMN "engine_status" varchar(32),
  ADD COLUMN "status_revision" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE INDEX "workflow_runs_engine_status_idx" ON "workflow_runs" ("engine_status", "created_at", "id");
