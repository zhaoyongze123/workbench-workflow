-- Add owner_user_id for per-user isolation under Workbench SSO
ALTER TABLE "workflows" ADD COLUMN IF NOT EXISTS "owner_user_id" varchar(120);
CREATE INDEX IF NOT EXISTS "workflows_owner_user_id_idx" ON "workflows" ("owner_user_id");
