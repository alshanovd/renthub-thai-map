CREATE TABLE "favorites" (
	"listing_id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "contacts" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "group_id" text;--> statement-breakpoint
CREATE INDEX "listings_group_id_idx" ON "listings" USING btree ("group_id");