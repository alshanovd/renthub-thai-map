import type { Bounds } from "@/lib/store";

import {
  allSources,
  allTypes,
  LISTING_SOURCES,
  type ListingSource,
  TYPE_KEYS,
  type TypeKey,
  typeKeyOf,
} from "./facets";
import type { ListingSummary, Pin, PriceMode, PriceRange } from "./types";

export type SortOrder = "price-asc" | "price-desc" | "updated";

/** The applied search (lives in the URL, see `@/lib/search-params`). */
export type Search = {
  mode: PriceMode;
  /** Upper bound for the active mode's minimum price, in THB. `Infinity` means no limit. */
  max: number;
  /** Also include call-for-price listings of the active mode. */
  call: boolean;
  sort: SortOrder;
  /** Property types to show (canonical order, never empty; all of them = no filter). */
  types: readonly TypeKey[];
  /** Sources to show (canonical order, never empty; both = no filter). */
  sources: readonly ListingSource[];
};

export const DEFAULT_SEARCH: Search = {
  mode: "day",
  max: 800,
  call: false,
  sort: "price-asc",
  types: TYPE_KEYS,
  sources: LISTING_SOURCES,
};

/** The fields that decide which listings match (sort only orders them). */
export type SearchFilter = Pick<Search, "mode" | "max" | "call" | "types" | "sources">;

type PricedListing = Pick<ListingSummary, "daily" | "monthly" | "short">;

/** The active mode's price range of a listing. */
export function modePrice(listing: PricedListing, mode: PriceMode): PriceRange {
  if (mode === "month") return listing.monthly;
  if (mode === "short") return listing.short;
  return listing.daily;
}

/** Minimum price of an `AMOUNT` range (falls back to max), otherwise null. */
function minAmount(range: PriceRange): number | null {
  if (range.type !== "AMOUNT") return null;
  return range.min ?? range.max ?? null;
}

/** True when the listing's price passes the search's price filter. */
function matchesPrice(listing: PricedListing, search: Pick<Search, "mode" | "max" | "call">) {
  const range = modePrice(listing, search.mode);
  if (range.type === "CALL") return search.call;
  const min = minAmount(range);
  return min !== null && min <= search.max;
}

/**
 * True when the listing itself passes the search's filters: the active mode's price, the
 * property type (a null type counts as apartment) and the source. Sort is irrelevant. Mirrors
 * `searchFilterSql`.
 */
export function matchesSearch(
  listing: Pick<ListingSummary, "daily" | "monthly" | "short" | "propertyType" | "source">,
  search: SearchFilter,
): boolean {
  if (!matchesPrice(listing, search)) return false;
  if (!allTypes(search.types)) {
    const key = typeKeyOf(listing.propertyType);
    if (key === null || !search.types.includes(key)) return false;
  }
  return allSources(search.sources) || search.sources.includes(listing.source);
}

/** Key of a listing's duplicate group (its own id when standalone). */
export const groupKey = (listing: Pick<ListingSummary, "id" | "groupId">): string =>
  listing.groupId ?? listing.id;

const isCanonical = (listing: Pick<ListingSummary, "id" | "groupId">) =>
  listing.groupId === listing.id;

function byId(a: Pick<ListingSummary, "id">, b: Pick<ListingSummary, "id">): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * One listing per duplicate group, keeping the input order of the kept ones: the canonical
 * member when present, otherwise the member with the smallest id (byte order). Applied to the
 * listings that match a search, it mirrors `representativeSql`.
 */
export function oneListingPerGroup<T extends Pick<ListingSummary, "id" | "groupId">>(
  listings: readonly T[],
): T[] {
  const best = new Map<string, T>();
  for (const listing of listings) {
    const key = groupKey(listing);
    const current = best.get(key);
    if (
      !current ||
      (isCanonical(listing) && !isCanonical(current)) ||
      (!isCanonical(current) && byId(listing, current) < 0)
    ) {
      best.set(key, listing);
    }
  }
  return listings.filter((listing) => best.get(groupKey(listing)) === listing);
}

/** `refreshedAt` as epoch ms; missing dates sort as oldest. */
function refreshedTime(listing: ListingSummary): number {
  return listing.refreshedAt === null ? Number.NEGATIVE_INFINITY : Date.parse(listing.refreshedAt);
}

/**
 * Filters by the search (price, types, sources), keeps one listing per duplicate group among the
 * matching ones (`oneListingPerGroup`) and sorts.
 * Price sorts put call-for-price listings last (in both directions); ties break by id.
 * `updated` sorts by `refreshedAt`, newest first, nulls last.
 */
export function applySearch(listings: readonly ListingSummary[], search: Search): ListingSummary[] {
  const result = oneListingPerGroup(listings.filter((listing) => matchesSearch(listing, search)));
  const price = (listing: ListingSummary) => minAmount(modePrice(listing, search.mode));

  if (search.sort === "updated") {
    return result.toSorted((a, b) => refreshedTime(b) - refreshedTime(a) || byId(a, b));
  }

  const direction = search.sort === "price-desc" ? -1 : 1;
  return result.toSorted((a, b) => {
    const pa = price(a);
    const pb = price(b);
    if (pa === null || pb === null) {
      if (pa === pb) return byId(a, b);
      return pa === null ? 1 : -1;
    }
    return (pa - pb) * direction || byId(a, b);
  });
}

/** True when the listing has coordinates inside `bounds` (handles antimeridian-crossing bounds). */
export function inBounds(listing: Pick<ListingSummary, "lat" | "lng">, bounds: Bounds): boolean {
  const { lat, lng } = listing;
  if (lat === null || lng === null) return false;
  if (lat < bounds.south || lat > bounds.north) return false;
  if (bounds.west <= bounds.east) return lng >= bounds.west && lng <= bounds.east;
  return lng >= bounds.west || lng <= bounds.east;
}

/** Listings that can be drawn on the map. */
export function hasLocation(
  listing: ListingSummary,
): listing is ListingSummary & { lat: number; lng: number } {
  return listing.lat !== null && listing.lng !== null;
}

/**
 * A map pin built from card data (favorites, a selection outside the loaded pins), priced like
 * the server's pins: the active mode's minimum, `call` for call-for-price. Null without location.
 */
export function pinFromCard(listing: ListingSummary, mode: PriceMode): Pin | null {
  if (!hasLocation(listing)) return null;
  const range = modePrice(listing, mode);
  return {
    id: listing.id,
    lat: listing.lat,
    lng: listing.lng,
    price: minAmount(range),
    kind: range.type === "CALL" ? "call" : "amount",
    ...(listing.deleted ? { deleted: true } : {}),
  };
}
