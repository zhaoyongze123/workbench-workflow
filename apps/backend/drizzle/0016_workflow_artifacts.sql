CREATE TABLE IF NOT EXISTS "workflow_artifacts" (
  "ref" varchar(64) PRIMARY KEY NOT NULL,
  "workflow_id" uuid NOT NULL REFERENCES "workflows"("id") ON DELETE CASCADE,
  "run_id" uuid REFERENCES "workflow_runs"("id") ON DELETE CASCADE,
  "conductor_workflow_id" varchar(120),
  "conductor_task_id" varchar(120),
  "source_node_id" varchar(120) DEFAULT '' NOT NULL,
  "source_output_id" varchar(120),
  "owner_user_id" varchar(120),
  "label" varchar(120),
  "storage_driver" varchar(24) NOT NULL,
  "object_key" varchar(512) NOT NULL,
  "file_name" varchar(255) NOT NULL,
  "mime_type" varchar(255) DEFAULT 'application/octet-stream' NOT NULL,
  "size_bytes" integer NOT NULL,
  "sha256" varchar(64) NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "workflow_artifacts_run_idx"
  ON "workflow_artifacts" ("run_id", "created_at");

CREATE INDEX IF NOT EXISTS "workflow_artifacts_cwf_idx"
  ON "workflow_artifacts" ("conductor_workflow_id", "created_at");

CREATE INDEX IF NOT EXISTS "workflow_artifacts_expires_idx"
  ON "workflow_artifacts" ("expires_at");

CREATE UNIQUE INDEX IF NOT EXISTS "workflow_artifacts_run_source_output_uidx"
  ON "workflow_artifacts" ("run_id", "source_output_id")
  WHERE "run_id" IS NOT NULL AND "source_output_id" IS NOT NULL;
