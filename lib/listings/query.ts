import { and, eq, max, or, sql } from "drizzle-orm";

import { type Db, schema } from "@/lib/db/client";

import { groupPricesSql } from "./api-sql";
import type {
  GroupPrices,
  ListingAlternate,
  ListingContacts,
  ListingSource,
  ListingSummary,
  PropertyType,
  ShortTerms,
} from "./types";

/** Cache tag of the data API's cached queries; `/api/revalidate` invalidates it after a scrape. */
export const LISTINGS_TAG = "listings";

const { listings, scrapeRuns } = schema;

/** Columns needed for a `ListingSummary`; pictures are reduced to their paths in SQL. */
export const summaryColumns = {
  id: listings.id,
  source: listings.source,
  propertyType: listings.propertyType,
  slug: listings.slug,
  name: listings.name,
  district: listings.district,
  subdistrict: listings.subdistrict,
  lat: listings.lat,
  lng: listings.lng,
  dailyType: listings.dailyType,
  dailyMin: listings.dailyMin,
  dailyMax: listings.dailyMax,
  monthlyType: listings.monthlyType,
  monthlyMin: listings.monthlyMin,
  monthlyMax: listings.monthlyMax,
  shortType: listings.shortType,
  shortMin: listings.shortMin,
  shortMax: listings.shortMax,
  shortTerms: listings.shortTerms,
  coverPicture: listings.coverPicture,
  pictures: sql<string[]>`jsonb_path_query_array(${listings.pictures}, '$[*].path')`,
  roomCount: sql<number>`jsonb_array_length(${listings.rooms})::int`,
  renthubRefreshedAt: listings.renthubRefreshedAt,
  deletedAt: listings.deletedAt,
  groupId: listings.groupId,
  groupPrices: sql<GroupPrices | null>`${groupPricesSql}`,
  contacts: listings.contacts,
  /**
   * The other active members of the listing's duplicate group, by id. Written as plain SQL:
   * drizzle leaves the select list's columns unqualified, which a correlated subquery over the
   * same table can't tell apart.
   */
  alternates: sql<ListingAlternate[] | null>`(
    select jsonb_agg(
      jsonb_build_object('id', member.id, 'source', member.source, 'slug', member.slug, 'contacts', member.contacts)
      order by member.id collate "C"
    )
    from listings as member
    where listings.group_id is not null
      and member.group_id = listings.group_id
      and member.id <> listings.id
      and member.deleted_at is null
  )`,
};

export type SummaryRow = {
  id: string;
  source: ListingSource;
  propertyType: PropertyType | null;
  slug: string;
  name: string;
  district: string | null;
  subdistrict: string | null;
  lat: number | null;
  lng: number | null;
  dailyType: string;
  dailyMin: number | null;
  dailyMax: number | null;
  monthlyType: string;
  monthlyMin: number | null;
  monthlyMax: number | null;
  shortType: string;
  shortMin: number | null;
  shortMax: number | null;
  shortTerms: ShortTerms | null;
  coverPicture: string | null;
  pictures: string[] | null;
  roomCount: number | string | null;
  renthubRefreshedAt: Date | string | null;
  deletedAt: Date | string | null;
  groupId: string | null;
  groupPrices: GroupPrices | null;
  contacts: ListingContacts | null;
  alternates: ListingAlternate[] | null;
};

export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const finite = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) ? value : null;

/** Maps a DB row to the client payload shape. Pure; exported for tests. */
export function toListingSummary(row: SummaryRow): ListingSummary {
  const pictures = Array.isArray(row.pictures)
    ? row.pictures.filter((p): p is string => typeof p === "string" && p.length > 0)
    : [];
  const lat = finite(row.lat);
  const lng = finite(row.lng);
  const hasLocation = lat !== null && lng !== null;
  return {
    id: row.id,
    source: row.source,
    propertyType: row.propertyType,
    slug: row.slug,
    name: row.name,
    district: row.district,
    subdistrict: row.subdistrict,
    lat: hasLocation ? lat : null,
    lng: hasLocation ? lng : null,
    daily: { type: row.dailyType, min: row.dailyMin, max: row.dailyMax },
    monthly: { type: row.monthlyType, min: row.monthlyMin, max: row.monthlyMax },
    short: { type: row.shortType, min: row.shortMin, max: row.shortMax },
    shortTerms: row.shortTerms ?? {},
    cover: row.coverPicture ?? pictures[0] ?? null,
    pictures,
    roomCount: Number(row.roomCount ?? 0),
    refreshedAt: toIso(row.renthubRefreshedAt),
    deleted: row.deletedAt !== null,
    groupId: row.groupId,
    groupPrices: row.groupPrices ?? null,
    alternates: Array.isArray(row.alternates)
      ? row.alternates.map((alt) => ({ ...alt, contacts: alt.contacts ?? {} }))
      : [],
    contacts: row.contacts ?? {},
  };
}

/**
 * ISO `finished_at` of the latest successful run that checked the listings' status (uncached):
 * a non-partial full scrape, or any successful refresh. A refresh is accepted even when partial
 * (budget ran out, or a search failed): every listing it saw has a fresh status and leftovers
 * keep their previous details. A refresh that saw nothing is recorded as failed, not success.
 */
export async function queryLastScrapeAt(db: Db): Promise<string | null> {
  const [lastRun] = await db
    .select({ finishedAt: max(scrapeRuns.finishedAt) })
    .from(scrapeRuns)
    .where(
      and(
        eq(scrapeRuns.status, "success"),
        or(eq(scrapeRuns.partial, false), eq(scrapeRuns.kind, "refresh")),
      ),
    );
  return toIso(lastRun?.finishedAt);
}
