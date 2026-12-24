-- Performance indexes for hot queries across workflows, triggers, trigger_records, workflow_runs, and workflow_capabilities
CREATE INDEX IF NOT EXISTS "workflows_updated_at_idx" ON "workflows" ("updated_at" DESC);

CREATE INDEX IF NOT EXISTS "workflow_triggers_workflow_updated_idx" ON "workflow_triggers" ("workflow_id", "updated_at" DESC);
CREATE INDEX IF NOT EXISTS "workflow_triggers_type_enabled_idx" ON "workflow_triggers" ("type", "enabled");

CREATE INDEX IF NOT EXISTS "trigger_records_created_at_idx" ON "trigger_records" ("created_at" DESC);
CREATE INDEX IF NOT EXISTS "trigger_records_workflow_created_idx" ON "trigger_records" ("workflow_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "trigger_records_trigger_created_idx" ON "trigger_records" ("trigger_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "workflow_runs_created_at_idx" ON "workflow_runs" ("created_at" DESC);
CREATE INDEX IF NOT EXISTS "workflow_runs_workflow_created_idx" ON "workflow_runs" ("workflow_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "workflow_runs_workflow_kind_created_idx" ON "workflow_runs" ("workflow_id", "kind", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "workflow_runs_conductor_id_idx" ON "workflow_runs" ("conductor_workflow_id");

CREATE INDEX IF NOT EXISTS "workflow_capabilities_workflow_updated_idx" ON "workflow_capabilities" ("workflow_id", "updated_at" DESC);
