CREATE TABLE IF NOT EXISTS "ax_idempotency_records" (
  "owner_user_id" varchar(120) NOT NULL,
  "action" varchar(64) NOT NULL,
  "idempotency_key" varchar(128) NOT NULL,
  "request_hash" varchar(64) NOT NULL,
  "status" varchar(20) NOT NULL,
  "response_json" jsonb,
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "ax_idempotency_records_pk" PRIMARY KEY ("owner_user_id", "action", "idempotency_key")
);

CREATE INDEX IF NOT EXISTS "ax_idempotency_records_expires_idx"
  ON "ax_idempotency_records" ("expires_at");
