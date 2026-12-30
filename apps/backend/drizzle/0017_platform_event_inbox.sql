CREATE TABLE IF NOT EXISTS "platform_event_inbox" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "subscription_id" varchar(120) NOT NULL,
  "event_id" varchar(120) NOT NULL,
  "delivery_id" varchar(120) NOT NULL,
  "source_app" varchar(128) NOT NULL,
  "event_key" varchar(128) NOT NULL,
  "version" integer NOT NULL,
  "occurred_at" timestamp with time zone NOT NULL,
  "payload" jsonb NOT NULL,
  "status" varchar(24) DEFAULT 'pending' NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "next_retry_at" timestamp with time zone,
  "last_error" varchar(1000),
  "dispatched_run_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "platform_event_inbox_sub_event_uidx" ON "platform_event_inbox" USING btree ("subscription_id","event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "platform_event_inbox_status_retry_idx" ON "platform_event_inbox" USING btree ("status","next_retry_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "platform_event_inbox_triple_idx" ON "platform_event_inbox" USING btree ("source_app","event_key","version");
