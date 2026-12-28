ALTER TABLE "workflows" ADD COLUMN IF NOT EXISTS "failure_notification_config" jsonb;

CREATE TABLE IF NOT EXISTS "workflow_delegations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workflow_id" uuid NOT NULL REFERENCES "workflows"("id") ON DELETE CASCADE,
  "owner_user_id" varchar(120) NOT NULL,
  "request_id" varchar(120) NOT NULL UNIQUE,
  "grant_id" varchar(120),
  "status" varchar(24) DEFAULT 'pending' NOT NULL,
  "requested_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "granted_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "description" varchar(500) NOT NULL,
  "expires_at" timestamptz,
  "last_error" varchar(1000),
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "workflow_delegations_wf_status_idx" ON "workflow_delegations" ("workflow_id", "status");
CREATE INDEX IF NOT EXISTS "workflow_delegations_owner_status_idx" ON "workflow_delegations" ("owner_user_id", "status");

CREATE TABLE IF NOT EXISTS "inbox_notification_records" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workflow_id" uuid NOT NULL REFERENCES "workflows"("id") ON DELETE CASCADE,
  "run_id" uuid NOT NULL REFERENCES "workflow_runs"("id") ON DELETE CASCADE,
  "notification_id" varchar(120),
  "idempotency_key" varchar(128) NOT NULL UNIQUE,
  "completion_mode" varchar(24) DEFAULT 'shared' NOT NULL,
  "status" varchar(24) DEFAULT 'sent' NOT NULL,
  "recipient_users" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "last_error" varchar(1000),
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "inbox_notification_records_run_idx" ON "inbox_notification_records" ("run_id");

CREATE TABLE IF NOT EXISTS "inbox_action_executions" (
  "action_execution_id" varchar(128) PRIMARY KEY NOT NULL,
  "run_id" uuid NOT NULL,
  "actor_user_id" varchar(120) NOT NULL,
  "action_key" varchar(120) NOT NULL,
  "reason" text,
  "result_json" jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "inbox_action_executions_run_idx" ON "inbox_action_executions" ("run_id");
