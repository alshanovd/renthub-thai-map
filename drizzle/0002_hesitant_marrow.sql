ALTER TABLE "listings" ADD COLUMN "source" text DEFAULT 'renthub' NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "property_type" text;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "short_type" text DEFAULT 'NONE' NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "short_min" integer;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "short_max" integer;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "short_terms" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "scrape_runs" ADD COLUMN "kind" text DEFAULT 'full' NOT NULL;--> statement-breakpoint
CREATE INDEX "listings_monthly_min_idx" ON "listings" USING btree ("monthly_min");--> statement-breakpoint
CREATE INDEX "listings_short_min_idx" ON "listings" USING btree ("short_min");