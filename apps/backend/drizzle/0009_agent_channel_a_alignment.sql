ALTER TABLE "agent_executions" ADD COLUMN IF NOT EXISTS "request_id" varchar(64);
ALTER TABLE "agent_executions" ADD COLUMN IF NOT EXISTS "stream_url" varchar(1000);
ALTER TABLE "agent_executions" ADD COLUMN IF NOT EXISTS "input_message" text;
ALTER TABLE "agent_executions" ADD COLUMN IF NOT EXISTS "answer" text;
ALTER TABLE "agent_executions" ADD COLUMN IF NOT EXISTS "model_name" varchar(120);
ALTER TABLE "agent_executions" ADD COLUMN IF NOT EXISTS "interaction_required" boolean NOT NULL DEFAULT false;
ALTER TABLE "agent_executions" ADD COLUMN IF NOT EXISTS "usage" jsonb;
