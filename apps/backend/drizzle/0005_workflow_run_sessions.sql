-- Persist Agent run sessions in PostgreSQL isolated by (conductor_workflow_id, agent_code)
CREATE TABLE IF NOT EXISTS "workflow_run_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conductor_workflow_id" varchar(120) NOT NULL,
  "agent_code" varchar(120) NOT NULL,
  "session_id" varchar(200) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "workflow_run_sessions_wf_agent_idx"
  ON "workflow_run_sessions" ("conductor_workflow_id", "agent_code");
