ALTER TABLE "workflows" ADD COLUMN IF NOT EXISTS "published_version_label" varchar(32);
ALTER TABLE "workflows" ADD COLUMN IF NOT EXISTS "published_draft_revision" integer;
ALTER TABLE "workflow_versions" ADD COLUMN IF NOT EXISTS "version_label" varchar(32);
ALTER TABLE "workflow_versions" ADD COLUMN IF NOT EXISTS "release_notes" text;
