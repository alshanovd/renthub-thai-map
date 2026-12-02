/**
 * Pure mapping from a validated renthub listing detail to a `listings` row.
 */
import type {
  ListingAmenities,
  ListingFees,
  ListingPicture,
  ListingRoom,
  NearbyZone,
  PriceRange,
  PropertyType,
  ShortTerms,
} from "@/lib/db/schema";

import {
  normalizeLocation,
  normalizePrice,
  stripTypename,
  text,
  toDate,
  toInt,
} from "../../shared/normalize";
import { normalizeContacts } from "../../shared/contacts";
import { redactContacts } from "../../shared/redact";
import type { ListingRow } from "../types";
import type { ListingDetail, RawRoomShortTerm, RawShortTermPrice } from "./schemas";

export const MAX_NEARBY_ZONES = 5;

export interface MappedListing {
  row: ListingRow;
  /** True when renthub has no usable coordinates for this listing. */
  noLocation: boolean;
}

const SHORT_TERMS = ["oneMonth", "threeMonth", "sixMonth"] as const;

export interface MappedShortPrice {
  /** `AMOUNT` when some offered term has a price above 0, else `NONE`. */
  type: "AMOUNT" | "NONE";
  min: number | null;
  max: number | null;
  terms: ShortTerms;
}

const NO_SHORT: MappedShortPrice = { type: "NONE", min: null, max: null, terms: {} };

/**
 * A listing's `price.shortTerm` → per-month short-contract prices. Only terms with
 * `shortContract: true` and a positive amount are kept; `min`/`max` span those terms.
 */
export function mapShortTerm(raw: RawShortTermPrice | null | undefined): MappedShortPrice {
  if (raw?.shortContract !== true) return NO_SHORT;
  const terms: ShortTerms = {};
  for (const term of SHORT_TERMS) {
    const range = raw[term];
    if (range?.shortContract !== true) continue;
    const price = normalizePrice({ type: "AMOUNT", ...range });
    if (price.min !== null) terms[term] = price;
  }
  return shortFromTerms(terms);
}

function shortFromTerms(terms: ShortTerms): MappedShortPrice {
  const ranges = Object.values(terms).filter((r): r is PriceRange => r?.min != null);
  if (ranges.length === 0) return NO_SHORT;
  return {
    type: "AMOUNT",
    min: Math.min(...ranges.map((r) => r.min as number)),
    max: Math.max(...ranges.map((r) => r.max ?? (r.min as number))),
    terms,
  };
}

/** A room's flat `price.shortTerm` (`{oneMonth: 6000, …}`) → the terms with a positive price. */
export function mapRoomShortTerm(raw: RawRoomShortTerm | null | undefined): ShortTerms | undefined {
  const terms: ShortTerms = {};
  for (const term of SHORT_TERMS) {
    const amount = toInt(raw?.[term]);
    if (amount !== null && amount > 0) terms[term] = { type: "AMOUNT", min: amount, max: amount };
  }
  return Object.keys(terms).length > 0 ? terms : undefined;
}

/** `HOTEL` when renthub flags the apartment as a hotel, else `APARTMENT`. */
export function renthubPropertyType(isHotel: boolean | null | undefined): PropertyType {
  return isHotel === true ? "HOTEL" : "APARTMENT";
}

export function mapPictures(pictures: ListingDetail["pictures"]): ListingPicture[] {
  return (pictures ?? [])
    .map((picture, index) => ({ picture, index }))
    .toSorted(
      (a, b) =>
        (a.picture.position ?? Number.MAX_SAFE_INTEGER) -
          (b.picture.position ?? Number.MAX_SAFE_INTEGER) || a.index - b.index,
    )
    .filter(({ picture }) => picture.pictureUrl.trim() !== "")
    .map(({ picture }) => ({
      path: picture.pictureUrl,
      caption: redactContacts(text(picture.caption)),
    }));
}

export function mapRooms(rooms: ListingDetail["rooms"]): ListingRoom[] {
  return (rooms ?? []).map((room) => {
    const short = mapRoomShortTerm(room.price?.shortTerm);
    return {
      name: redactContacts(text(room.roomName)),
      type: text(room.roomType),
      minSize: room.minSize ?? null,
      maxSize: room.maxSize ?? null,
      daily: normalizePrice(room.price?.daily),
      monthly: normalizePrice(room.price?.monthly),
      ...(short ? { short } : {}),
      available: room.availability ?? null,
    };
  });
}

function mapAmenities(amenities: ListingDetail["amenities"]): ListingAmenities {
  const out: ListingAmenities = {};
  for (const [key, value] of Object.entries(amenities ?? {})) {
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

function mapFees(fee: unknown): ListingFees {
  if (typeof fee !== "object" || fee === null || Array.isArray(fee)) return {};
  return stripTypename(fee as ListingFees);
}

function mapNearbyZones(zones: ListingDetail["nearbyZones"]): NearbyZone[] {
  return (zones ?? []).slice(0, MAX_NEARBY_ZONES).map((zone) => ({
    name: zone.name,
    zoneType: zone.zoneType ?? null,
    distance: zone.distance ?? null,
  }));
}

export interface ToRowOptions {
  /** Keys of the searches the listing was seen in (→ `source_searches`). */
  searches: readonly string[];
  /** The run's start time (→ `first_seen_at` / `last_seen_at`). */
  now: Date;
  /** When the detail was fetched (cache entry time); defaults to `now`. */
  detailFetchedAt?: Date;
  /** `apartmentIsHotel` from the search result (detail pages don't carry it). */
  isHotel?: boolean | null;
}

/** Maps a validated detail to a `listings` row. */
export function toListingRow(detail: ListingDetail, options: ToRowOptions): MappedListing {
  const { searches, now, detailFetchedAt = now } = options;
  const location = normalizeLocation(detail.location);
  const daily = normalizePrice(detail.price.daily);
  const monthly = normalizePrice(detail.price.monthly);
  const short = mapShortTerm(detail.price.shortTerm);
  const pictures = mapPictures(detail.pictures);
  const reviewCount = toInt(detail.review?.totalCount) ?? 0;

  const row: MappedListing["row"] = {
    id: detail.id,
    source: "renthub",
    propertyType: renthubPropertyType(detail.apartmentIsHotel ?? options.isHotel),
    slug: detail.slug,
    slugTh: text(detail.slugPerLocale?.th),
    name: redactContacts(detail.name.trim() || detail.slug),
    title: redactContacts(text(detail.title)),

    province: text(detail.province),
    district: text(detail.district),
    subdistrict: text(detail.subdistrict),
    road: text(detail.road),
    street: text(detail.street),
    houseNumber: text(detail.houseNumber),

    lat: location?.lat ?? null,
    lng: location?.lng ?? null,

    dailyType: daily.type,
    dailyMin: daily.min,
    dailyMax: daily.max,
    monthlyType: monthly.type,
    monthlyMin: monthly.min,
    monthlyMax: monthly.max,
    shortType: short.type,
    shortMin: short.min,
    shortMax: short.max,
    shortTerms: short.terms,

    coverPicture: text(detail.coverPicture) ?? pictures[0]?.path ?? null,
    pictures,
    rooms: mapRooms(detail.rooms),
    amenities: mapAmenities(detail.amenities),
    fees: mapFees(detail.fee),
    nearbyZones: mapNearbyZones(detail.nearbyZones),

    contacts: normalizeContacts(detail.contactInformation),
    description: redactContacts(text(detail.description)),
    sponsorPackage: text(detail.sponsorPackage),
    reviewScore: reviewCount > 0 ? (detail.review?.score ?? null) : null,
    reviewCount,
    totalViews: toInt(detail.totalView),

    sourceSearches: [...searches],

    renthubUpdatedAt: toDate(detail.updatedAt),
    renthubRefreshedAt: toDate(detail.refreshedAt),
    detailFetchedAt,
    firstSeenAt: now,
    lastSeenAt: now,
    deletedAt: null,
  };

  return { row, noLocation: location === null };
}
