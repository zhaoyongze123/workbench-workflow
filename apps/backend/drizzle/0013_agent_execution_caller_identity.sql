ALTER TABLE "agent_executions" ADD COLUMN IF NOT EXISTS "auth_mode" varchar(32);
ALTER TABLE "agent_executions" ADD COLUMN IF NOT EXISTS "delegation_grant_id" varchar(120);
