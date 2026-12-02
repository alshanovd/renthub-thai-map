import type { ListingContacts, PriceRange, PropertyType, ShortTerms } from "@/lib/db/schema";
import type { ListingSource } from "@/lib/db/sources";

export type { ListingContacts, ListingSource, PriceRange, PropertyType, ShortTerms };

/**
 * Which price the UI is searching/sorting by: `day` (daily), `month` (monthly) or `short`
 * (per-month price of a 1/3/6-month short contract).
 */
export type PriceMode = "day" | "month" | "short";

/** Another active member of the listing's duplicate group (the same rental on another site). */
export type ListingAlternate = {
  id: string;
  source: ListingSource;
  slug: string;
  contacts: ListingContacts;
};

/**
 * A duplicate group's combined prices (see `groupPricesSql`): per mode and per short term, the
 * lowest min and highest max over the members with an `AMOUNT`, else the listing's own range.
 */
export type GroupPrices = {
  daily: PriceRange;
  monthly: PriceRange;
  short: PriceRange;
  shortTerms: ShortTerms;
};

/** One listing as sent to the client. Keep it lean: it is shipped for every listing. */
export type ListingSummary = {
  id: string;
  /** Which site the listing comes from (image CDN and page URL depend on it). */
  source: ListingSource;
  slug: string;
  name: string;
  district: string | null;
  subdistrict: string | null;
  /** Null lat/lng means the source has no location for this listing. */
  lat: number | null;
  lng: number | null;
  /** `APARTMENT` | `HOTEL` | `CONDO` | `HOME` | `BUSINESS`; null (not scraped since) = apartment. */
  propertyType: PropertyType | null;
  daily: PriceRange;
  monthly: PriceRange;
  /** Per-month short-contract range (`type` `NONE` when the listing offers none). */
  short: PriceRange;
  /** The short contracts on offer (1/3/6 months), each a per-month range. */
  shortTerms: ShortTerms;
  /** CDN path of `source`'s CDN (see `thumbUrl` / `fullUrl` in `@/lib/images`). */
  cover: string | null;
  /** CDN paths, ordered by renthub's position. */
  pictures: string[];
  roomCount: number;
  /** ISO timestamp of renthub's `refreshedAt`. */
  refreshedAt: string | null;
  /** True when the listing is soft-deleted (no longer in any search). */
  deleted: boolean;
  /** Duplicate group: null when standalone, else the canonical member's id. */
  groupId: string | null;
  /**
   * The group's combined prices, shown on the card, the pin preview and the viewer; null when
   * standalone. `daily` / `monthly` / `short` above stay the listing's own (filters, sort, pins).
   */
  groupPrices: GroupPrices | null;
  /** The other active members of the group (empty when standalone). */
  alternates: ListingAlternate[];
  /** Owner contacts (`{}` when none). */
  contacts: ListingContacts;
};

/** Card data served by `/api/listings?ids=` (same shape as `ListingSummary`). */
export type ListingCard = ListingSummary;

/** Price kind of a pin: 0 = `AMOUNT`, 1 = `CALL`. */
export type PinKind = 0 | 1;

/**
 * A pin on the wire: `[id, lat, lng, priceMin | null, kind]`; `priceMin` is the active mode's min
 * (null for CALL). Decoded into `Pin` once, by `fetchPins`.
 */
export type PinTuple = [
  id: string,
  lat: number,
  lng: number,
  priceMin: number | null,
  kind: PinKind,
];

/** A decoded map pin. `price` is the active mode's minimum (null for call-for-price). */
export type Pin = {
  id: string;
  lat: number;
  lng: number;
  price: number | null;
  kind: "amount" | "call";
  /** Set on favorite pins built from a soft-deleted card (drawn greyed out). */
  deleted?: boolean;
};

/** `GET /api/pins?bbox=…&mode=&max=&call=&sort=[&types=][&sources=]` (one pin per group) */
export type PinsResponse = {
  /** ISO `finished_at` of the latest successful, non-partial scrape run. */
  lastScrapeAt: string | null;
  /** Filtered listings with coordinates in the whole DB (not just the bbox): the "total". */
  total: number;
  /** Filtered listings without coordinates: the No location tab count. */
  noLocationTotal: number;
  /**
   * The type/source selection has listings with an amount in this mode (any max; call-for-price
   * doesn't count). False: e.g. propertyhub has no daily prices.
   */
  modeHasPrices: boolean;
  /** Filtered pins inside the bbox, in the requested sort order. */
  pins: PinTuple[];
};

/** `PinsResponse` with its pins decoded (what the client works with). */
export type PinsData = Omit<PinsResponse, "pins"> & { pins: Pin[] };

/** `GET /api/listings?ids=…` (unknown ids are omitted; soft-deleted ones included). */
export type ListingCardsResponse = { listings: ListingCard[] };

/** `GET /api/listings/no-location?…&cursor=&limit=` */
export type NoLocationResponse = { listings: ListingCard[]; nextCursor: string | null };

/**
 * `GET /api/favorites`, and the reply to `PUT /api/favorites` (`{ id }`) and
 * `DELETE /api/favorites?id=`: every favorite id, oldest first. `members[id]` lists the other
 * listings of a favorite's duplicate group (only for grouped favorites): a heart on any member
 * counts for the whole group.
 */
export type FavoritesResponse = { ids: string[]; members: Record<string, string[]> };
