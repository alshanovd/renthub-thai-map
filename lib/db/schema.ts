import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import type { ListingSource } from "./sources";

export { LISTING_SOURCES, PROPERTYHUB_ID_PREFIX, type ListingSource } from "./sources";

/**
 * Price type: `AMOUNT` | `CALL` | `NO_DAILY_RENTAL` | `NONE` (no short contract) | other strings
 * a source may add.
 */
export type PriceType = string;

/** A normalized price: `min`/`max` are null unless `type` is `AMOUNT`. */
export type PriceRange = {
  type: PriceType;
  min: number | null;
  max: number | null;
};

/** A photo; `path` is a CDN path (e.g. `/listing_picture/…jpg`), not a full URL. */
export type ListingPicture = {
  path: string;
  caption: string | null;
};

/**
 * Per-month prices of the short contracts a listing offers (renthub "short-term monthly"): only
 * the terms on offer are present.
 */
export type ShortTerms = {
  oneMonth?: PriceRange;
  threeMonth?: PriceRange;
  sixMonth?: PriceRange;
};

export type ListingRoom = {
  name: string | null;
  type: string | null;
  minSize: number | null;
  maxSize: number | null;
  daily: PriceRange;
  monthly: PriceRange;
  /** Short-contract prices of this room (absent when it offers none). */
  short?: ShortTerms;
  available: boolean | null;
};

/**
 * Kind of property: `APARTMENT` | `HOTEL` (renthub, from `apartmentIsHotel`) | `CONDO` | `HOME` |
 * `BUSINESS` (propertyhub). Null until the listing is scraped again.
 */
export type PropertyType = "APARTMENT" | "HOTEL" | "CONDO" | "HOME" | "BUSINESS";

export type NearbyZone = {
  name: string;
  zoneType: string | null;
  /** Distance in meters. */
  distance: number | null;
};

/** renthub `fee` object with `__typename` stripped (shape varies per fee kind). */
export type ListingFees = Record<string, unknown>;

/** renthub `amenities` flags (`has*`) with `__typename` stripped. */
export type ListingAmenities = Record<string, boolean>;

/**
 * Owner contacts, normalized from the source's structured contact fields (renthub
 * `contactInformation`, propertyhub's contact object). Empty strings are dropped, so `{}` means
 * no contacts. Phones are trimmed and de-duplicated; an extension is kept as `"… ext 12"`.
 */
export type ListingContacts = {
  name?: string | null;
  phones?: string[];
  lineId?: string | null;
  whatsapp?: string | null;
  email?: string | null;
  isAgency?: boolean | null;
  companyName?: string | null;
};

export type ScrapeRunStatus = "running" | "success" | "failed";

/** `full`: `pnpm scrape` (every detail page). `refresh`: incremental refresh (cron). */
export type ScrapeRunKind = "full" | "refresh";

const tstz = (name: string) => timestamp(name, { withTimezone: true });

export const listings = pgTable(
  "listings",
  {
    /** renthub id, or `ph-<id>` for propertyhub (see `PROPERTYHUB_ID_PREFIX`). */
    id: text("id").primaryKey(),
    source: text("source").$type<ListingSource>().notNull().default("renthub"),
    propertyType: text("property_type").$type<PropertyType>(),
    slug: text("slug").notNull(),
    slugTh: text("slug_th"),
    name: text("name").notNull(),
    title: text("title"),

    province: text("province"),
    district: text("district"),
    subdistrict: text("subdistrict"),
    road: text("road"),
    street: text("street"),
    houseNumber: text("house_number"),

    /** Null lat/lng means the source has no location for this listing. */
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),

    dailyType: text("daily_type").notNull(),
    dailyMin: integer("daily_min"),
    dailyMax: integer("daily_max"),
    monthlyType: text("monthly_type").notNull(),
    monthlyMin: integer("monthly_min"),
    monthlyMax: integer("monthly_max"),
    /** `AMOUNT` when some short contract (1/3/6 months) has a price, else `NONE`. */
    shortType: text("short_type").notNull().default("NONE"),
    /** Per-month price range over the short contracts offered. */
    shortMin: integer("short_min"),
    shortMax: integer("short_max"),
    shortTerms: jsonb("short_terms").$type<ShortTerms>().notNull().default({}),

    coverPicture: text("cover_picture"),
    pictures: jsonb("pictures").$type<ListingPicture[]>().notNull().default([]),
    rooms: jsonb("rooms").$type<ListingRoom[]>().notNull().default([]),
    amenities: jsonb("amenities").$type<ListingAmenities>().notNull().default({}),
    fees: jsonb("fees").$type<ListingFees>().notNull().default({}),
    nearbyZones: jsonb("nearby_zones").$type<NearbyZone[]>().notNull().default([]),

    /** Owner contacts from the source's structured contact fields (`{}` when none). */
    contacts: jsonb("contacts").$type<ListingContacts>().notNull().default({}),

    /**
     * Duplicate group (the same rental on several sources): null for a standalone listing,
     * otherwise the id of the group's canonical listing (which has `group_id = id`).
     */
    groupId: text("group_id"),

    description: text("description"),
    sponsorPackage: text("sponsor_package"),
    reviewScore: real("review_score"),
    reviewCount: integer("review_count").notNull().default(0),
    totalViews: integer("total_views"),

    /**
     * The searches the listing is currently in (`daily`, `monthly`, `short`, propertyhub's
     * `ph-*`). Replaced on every upsert, for the searches that run covered (a run of only some
     * searches keeps the other keys).
     */
    sourceSearches: text("source_searches").array().notNull().default([]),

    /** The source's (renthub's or propertyhub's) `updatedAt`; the name predates propertyhub. */
    renthubUpdatedAt: tstz("renthub_updated_at"),
    /** The source's `refreshedAt` (bumped when the owner re-promotes the listing). */
    renthubRefreshedAt: tstz("renthub_refreshed_at"),
    detailFetchedAt: tstz("detail_fetched_at").notNull(),
    firstSeenAt: tstz("first_seen_at").notNull().defaultNow(),
    lastSeenAt: tstz("last_seen_at").notNull().defaultNow(),
    /** Soft delete: set when the listing no longer appears in any scraped search. */
    deletedAt: tstz("deleted_at"),
  },
  (t) => [
    index("listings_deleted_at_idx").on(t.deletedAt),
    index("listings_daily_min_idx").on(t.dailyMin),
    index("listings_monthly_min_idx").on(t.monthlyMin),
    index("listings_short_min_idx").on(t.shortMin),
    index("listings_group_id_idx").on(t.groupId),
    /** Bbox lookups for `/api/pins`: active listings with a location only. */
    index("listings_active_lat_lng_idx")
      .on(t.lat, t.lng)
      .where(sql`${t.deletedAt} is null and ${t.lat} is not null`),
  ],
);

export const scrapeRuns = pgTable("scrape_runs", {
  id: serial("id").primaryKey(),
  startedAt: tstz("started_at").notNull().defaultNow(),
  finishedAt: tstz("finished_at"),
  status: text("status").$type<ScrapeRunStatus>().notNull().default("running"),
  kind: text("kind").$type<ScrapeRunKind>().notNull().default("full"),
  searches: text("searches").array().notNull().default([]),
  /** True when the run used `--limit` (so soft deletes were skipped). */
  partial: boolean("partial").notNull().default(false),
  listCount: integer("list_count").notNull().default(0),
  detailCount: integer("detail_count").notNull().default(0),
  upserted: integer("upserted").notNull().default(0),
  noLocation: integer("no_location").notNull().default(0),
  softDeleted: integer("soft_deleted").notNull().default(0),
  error: text("error"),
});

/**
 * One shared favorites list for every visitor (no identity). No foreign key: favorites of
 * soft-deleted listings are kept and shown as "No longer listed".
 */
export const favorites = pgTable("favorites", {
  listingId: text("listing_id").primaryKey(),
  createdAt: tstz("created_at").notNull().defaultNow(),
});

export type Listing = typeof listings.$inferSelect;
export type NewListing = typeof listings.$inferInsert;
export type ScrapeRun = typeof scrapeRuns.$inferSelect;
export type NewScrapeRun = typeof scrapeRuns.$inferInsert;
export type Favorite = typeof favorites.$inferSelect;
export type NewFavorite = typeof favorites.$inferInsert;
