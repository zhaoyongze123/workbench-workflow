-- 1. Isolate workflow_run_sessions per node_id
ALTER TABLE "workflow_run_sessions" ADD COLUMN IF NOT EXISTS "node_id" varchar(120) DEFAULT '' NOT NULL;
DROP INDEX IF EXISTS "workflow_run_sessions_wf_agent_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "workflow_run_sessions_wf_node_agent_idx"
  ON "workflow_run_sessions" ("conductor_workflow_id", "node_id", "agent_code");

-- 2. Persist external Agent remote execution links & idempotency state
CREATE TABLE IF NOT EXISTS "agent_executions" (
  "idempotency_key" varchar(255) PRIMARY KEY NOT NULL,
  "conductor_workflow_id" varchar(120) NOT NULL,
  "conductor_task_id" varchar(120) NOT NULL,
  "node_id" varchar(120) DEFAULT '' NOT NULL,
  "agent_code" varchar(120) NOT NULL,
  "remote_run_id" varchar(200),
  "conversation_id" varchar(200),
  "result_url" varchar(1000),
  "status" varchar(32) NOT NULL,
  "last_error" varchar(1000),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "agent_executions_wf_idx" ON "agent_executions" ("conductor_workflow_id");
CREATE INDEX IF NOT EXISTS "agent_executions_remote_run_idx" ON "agent_executions" ("remote_run_id");

-- 3. Official Workbench user sync persistence
CREATE TABLE IF NOT EXISTS "workbench_users" (
  "workbench_user_id" varchar(120) PRIMARY KEY NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "version" integer DEFAULT 0 NOT NULL,
  "username" varchar(200),
  "display_name" varchar(200),
  "email" varchar(320),
  "roles" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "profile" jsonb,
  "synced_at" timestamp with time zone DEFAULT now() NOT NULL
);

-- 4. Persistent schedule trigger slot deduplication
CREATE TABLE IF NOT EXISTS "trigger_schedule_slots" (
  "trigger_id" uuid NOT NULL REFERENCES "workflow_triggers"("id") ON DELETE CASCADE,
  "slot_minute" bigint NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "trigger_schedule_slots_pk" PRIMARY KEY ("trigger_id", "slot_minute")
);
