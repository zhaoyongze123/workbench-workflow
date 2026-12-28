CREATE TABLE IF NOT EXISTS "agent_human_interventions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workflow_id" uuid NOT NULL REFERENCES "workflows"("id") ON DELETE CASCADE,
  "run_id" uuid NOT NULL REFERENCES "workflow_runs"("id") ON DELETE CASCADE,
  "conductor_workflow_id" varchar(120) NOT NULL,
  "conductor_task_id" varchar(120) NOT NULL,
  "node_id" varchar(120) DEFAULT '' NOT NULL,
  "agent_code" varchar(120) NOT NULL,
  "conversation_id" varchar(200),
  "session_mode" varchar(16) DEFAULT 'isolated' NOT NULL,
  "output_schema" jsonb,
  "round" integer DEFAULT 1 NOT NULL,
  "question" text NOT NULL,
  "options" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "allow_custom_input" boolean DEFAULT true NOT NULL,
  "input_placeholder" varchar(300),
  "status" varchar(24) DEFAULT 'pending' NOT NULL,
  "selected_option" varchar(200),
  "custom_input" text,
  "actor_user_id" varchar(120),
  "last_error" varchar(1000),
  "resolved_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "agent_human_interventions_run_status_idx"
  ON "agent_human_interventions" ("run_id", "status");
CREATE INDEX IF NOT EXISTS "agent_human_interventions_wf_task_idx"
  ON "agent_human_interventions" ("conductor_workflow_id", "conductor_task_id");
CREATE INDEX IF NOT EXISTS "agent_human_interventions_status_updated_idx"
  ON "agent_human_interventions" ("status", "updated_at");

ALTER TABLE "inbox_notification_records"
  ADD COLUMN IF NOT EXISTS "kind" varchar(32) DEFAULT 'run_failed' NOT NULL;
ALTER TABLE "inbox_notification_records"
  ADD COLUMN IF NOT EXISTS "intervention_id" uuid REFERENCES "agent_human_interventions"("id") ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS "inbox_notification_records_intervention_idx"
  ON "inbox_notification_records" ("intervention_id");
