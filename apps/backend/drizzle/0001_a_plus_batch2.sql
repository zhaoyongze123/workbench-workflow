CREATE TABLE "workflow_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workflow_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "kind" varchar(16) DEFAULT 'production' NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "test_node_id" varchar(120);--> statement-breakpoint
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_versions_workflow_version_idx" ON "workflow_versions" USING btree ("workflow_id","version");--> statement-breakpoint
INSERT INTO "workflow_versions" ("workflow_id", "version", "definition", "snapshot", "created_at")
SELECT "id", "published_version", "published_definition", "published_snapshot", "updated_at"
FROM "workflows"
WHERE "published_version" IS NOT NULL
	AND "published_definition" IS NOT NULL
	AND "published_snapshot" IS NOT NULL
ON CONFLICT ("workflow_id", "version") DO NOTHING;