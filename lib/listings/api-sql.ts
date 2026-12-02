/**
 * SQL fragments for the data API: the search filter, one listing per duplicate group and the
 * sort orders, mirroring `matchesSearch` / `oneListingPerGroup` / `applySearch` in `./filter`.
 * Pure (no DB client), so tests can run them on an in-memory Postgres.
 */
import { and, between, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { listings } from "@/lib/db/schema";
import type { Bounds } from "@/lib/store";

import { allSources, allTypes, DEFAULT_PROPERTY_TYPE, TYPE_DB } from "./facets";
import type { Search, SearchFilter } from "./filter";
import type { PriceMode } from "./types";

/** `listings`, or an alias of it (the representative subquery compares two rows). */
type ListingsTable = typeof listings;

function modeColumns(mode: PriceMode, t: ListingsTable = listings) {
  if (mode === "month") return { type: t.monthlyType, min: t.monthlyMin, max: t.monthlyMax };
  if (mode === "short") return { type: t.shortType, min: t.shortMin, max: t.shortMax };
  return { type: t.dailyType, min: t.dailyMin, max: t.dailyMax };
}

/** The active mode's price type column (`AMOUNT`, `CALL`, `NONE`, …). */
export const priceTypeSql = (mode: PriceMode, t: ListingsTable = listings) =>
  modeColumns(mode, t).type;

/** The active mode's minimum `AMOUNT` price (min, falling back to max); null otherwise. */
export function priceMinSql(mode: PriceMode, t: ListingsTable = listings): SQL<number | null> {
  const c = modeColumns(mode, t);
  return sql<number | null>`(case when ${c.type} = 'AMOUNT' then coalesce(${c.min}, ${c.max}) end)`;
}

/** Not soft-deleted. */
export const activeSql = isNull(listings.deletedAt);

/** Has coordinates (the map can draw it). */
export const hasLocationSql = and(isNotNull(listings.lat), isNotNull(listings.lng)) as SQL;

/** No coordinates (the No location tab). */
export const noLocationSql = or(isNull(listings.lat), isNull(listings.lng)) as SQL;

/** `x = any(array[…]::text[])` for a non-empty list of strings. */
const anyOf = (column: SQL, values: readonly string[]) =>
  sql`${column} = any(array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[])`;

/** The type and source filters of `searchFilterSql` (null when every type and source is on). */
export function facetFilterSql(search: SearchFilter, t: ListingsTable = listings): SQL | null {
  const parts: SQL[] = [];
  if (!allTypes(search.types)) {
    parts.push(
      anyOf(
        sql`coalesce(${t.propertyType}, ${DEFAULT_PROPERTY_TYPE})`,
        search.types.map((key) => TYPE_DB[key]),
      ),
    );
  }
  if (!allSources(search.sources)) parts.push(anyOf(sql`${t.source}`, search.sources));
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0] : (and(...parts) as SQL);
}

/**
 * Same rule as `matchesSearch`: CALL only with `call`, otherwise an AMOUNT min ≤ `max`; the
 * property type among `types` (null counts as `APARTMENT`) unless all are selected; the source
 * among `sources` unless both are.
 */
export function searchFilterSql(search: SearchFilter, t: ListingsTable = listings): SQL {
  const price = priceMinSql(search.mode, t);
  const amount = Number.isFinite(search.max)
    ? sql`${price} <= ${search.max}`
    : sql`${price} is not null`;
  const priceFilter = search.call
    ? sql`(${priceTypeSql(search.mode, t)} = 'CALL' or ${amount})`
    : amount;
  const facets = facetFilterSql(search, t);
  return facets === null ? priceFilter : (and(priceFilter, facets) as SQL);
}

/**
 * Has an amount in the active mode, whatever the max (call-for-price doesn't count: the slider
 * can't reach it). With `facetFilterSql`, tells whether a type/source selection has prices in
 * this mode at all.
 */
export function pricedInModeSql(mode: PriceMode, t: ListingsTable = listings): SQL {
  return sql`(${priceMinSql(mode, t)} is not null)`;
}

/**
 * True for the row that represents its duplicate group among the active rows matching `search`
 * (use it together with `activeSql` and `searchFilterSql(search)`): a standalone listing, or a
 * member such that no other matching active member ranks before it. The canonical member
 * (`id = group_id`) ranks first, then the smallest id (byte order). Same as `oneListingPerGroup`.
 */
export function representativeSql(search: SearchFilter): SQL {
  const other = alias(listings, "other") as unknown as ListingsTable;
  return sql`(${listings.groupId} is null or not exists (
    select 1 from ${listings} "other"
    where ${other.groupId} = ${listings.groupId}
      and ${other.id} <> ${listings.id}
      and ${other.deletedAt} is null
      and ${searchFilterSql(search, other)}
      and (${other.id} = ${other.groupId}
        or (${listings.id} <> ${listings.groupId} and ${other.id} collate "C" < ${listings.id} collate "C"))
  ))`;
}

/** Inside a (non antimeridian-crossing) bbox. */
export function bboxSql(bbox: Bounds): SQL {
  return and(
    between(listings.lat, bbox.south, bbox.north),
    between(listings.lng, bbox.west, bbox.east),
  ) as SQL;
}

/**
 * Same order as `applySearch`: price sorts put call-for-price (null price) last in both
 * directions; `updated` is newest `renthub_refreshed_at` first, nulls last; ties by id
 * (byte order, like JS string comparison of ASCII ids).
 */
export function searchOrderSql(sort: Search["sort"], mode: PriceMode): SQL[] {
  const byId = sql`${listings.id} collate "C" asc`;
  if (sort === "updated") return [sql`${listings.renthubRefreshedAt} desc nulls last`, byId];
  const price = priceMinSql(mode);
  return [
    sql`(${price} is null) asc`,
    sort === "price-desc" ? sql`${price} desc` : sql`${price} asc`,
    byId,
  ];
}

/**
 * Combined range of one price column triple over the group members (`member`), or the listing's
 * own range (`listings`) when no member has an `AMOUNT`.
 */
function combinedRangeSql(type: string, min: string, max: string): SQL {
  const [mType, mMin, mMax] = [type, min, max].map((column) => sql.raw(`member.${column}`));
  const [oType, oMin, oMax] = [type, min, max].map((column) => sql.raw(`listings.${column}`));
  const amount = sql`${mType} = 'AMOUNT'`;
  return sql`case when bool_or(${amount})
    then jsonb_build_object(
      'type', 'AMOUNT',
      'min', min(coalesce(${mMin}, ${mMax})) filter (where ${amount}),
      'max', max(coalesce(${mMax}, ${mMin})) filter (where ${amount}))
    else jsonb_build_object('type', ${oType}, 'min', ${oMin}, 'max', ${oMax})
  end`;
}

/** Members of the listing's group: its active members, plus the listing itself even if deleted. */
const groupMembersSql = sql`member.group_id = listings.group_id
  and (member.deleted_at is null or member.id = listings.id)`;

/**
 * The duplicate group's combined prices (`GroupPrices`), null for a standalone listing. For each
 * of daily, monthly and short, and for each short term (1/3/6 months): the lowest min and the
 * highest max over the members with an `AMOUNT` price; when none has one, the listing's own
 * range (its `CALL`, `NO_DAILY_RENTAL`…, or no term at all). Filters and sorts keep using the
 * listing's own prices. Plain SQL (unqualified outer columns, see `alternates` in `./query`).
 */
export const groupPricesSql = sql`(
  select case when listings.group_id is null then null else jsonb_build_object(
    'daily', ${combinedRangeSql("daily_type", "daily_min", "daily_max")},
    'monthly', ${combinedRangeSql("monthly_type", "monthly_min", "monthly_max")},
    'short', ${combinedRangeSql("short_type", "short_min", "short_max")},
    'shortTerms', (
      select coalesce(jsonb_object_agg(term.key, term.range), '{}'::jsonb)
      from (
        select k.key, case when bool_or(member.short_terms -> k.key ->> 'type' = 'AMOUNT')
          then jsonb_build_object(
            'type', 'AMOUNT',
            'min', min(coalesce(
              (member.short_terms -> k.key ->> 'min')::numeric,
              (member.short_terms -> k.key ->> 'max')::numeric
            )) filter (where member.short_terms -> k.key ->> 'type' = 'AMOUNT'),
            'max', max(coalesce(
              (member.short_terms -> k.key ->> 'max')::numeric,
              (member.short_terms -> k.key ->> 'min')::numeric
            )) filter (where member.short_terms -> k.key ->> 'type' = 'AMOUNT'))
          else listings.short_terms -> k.key
        end as range
        from unnest(array['oneMonth', 'threeMonth', 'sixMonth']) as k(key)
        cross join listings as member
        where ${groupMembersSql}
        group by k.key
      ) as term
      where term.range is not null
    )
  ) end
  from listings as member
  where ${groupMembersSql}
)`;
