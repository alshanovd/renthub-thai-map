/**
 * Pure mapping from a validated propertyhub listing detail to a `listings` row.
 */
import type {
  ListingAmenities,
  ListingPicture,
  ListingRoom,
  NearbyZone,
  PriceRange,
  PropertyType,
  ShortTerms,
} from "@/lib/db/schema";
import { PROPERTYHUB_ID_PREFIX } from "@/lib/db/sources";

import { normalizeContacts } from "../../shared/contacts";
import { normalizeLocation, normalizePrice, text, toDate, toInt } from "../../shared/normalize";
import { redactContacts } from "../../shared/redact";
import type { ListingRow } from "../types";
import type { ListingDetail, RawForRent, RawNearbyZone, RawPhPrice } from "./schemas";
import { PROPERTYHUB_SEARCHES } from "./searches";

export const MAX_NEARBY_ZONES = 5;

/** Chiang Mai's province code in propertyhub's zone data. */
export const CHIANG_MAI_PROVINCE_CODE = 50;
export const CHIANG_MAI = "Chiang Mai";

export interface MappedListing {
  row: ListingRow;
  /** True when propertyhub has no usable coordinates for this listing. */
  noLocation: boolean;
  /** True when the listing is known to be outside Chiang Mai province (zone pages leak some). */
  outsideChiangMai: boolean;
}

/** Collapses runs of whitespace (titles come with tabs and padding); empty → null. */
const oneLine = (value: string | null | undefined) => text(value?.replace(/\s+/g, " "));

/**
 * A propertyhub price (`{type, price}`) → `PriceRange`. A missing price becomes `missingType`
 * (`NO_DAILY_RENTAL` / `NO_MONTHLY_RENTAL`); `AMOUNT` keeps a positive price as min = max.
 */
export function mapPrice(raw: RawPhPrice | null | undefined, missingType: string): PriceRange {
  const type = text(raw?.type);
  if (!type) return { type: missingType, min: null, max: null };
  return normalizePrice({ type, minPrice: raw?.price, maxPrice: raw?.price });
}

export interface MappedShortPrice {
  /** `AMOUNT` when some short contract has a price above 0, else `NONE`. */
  type: "AMOUNT" | "NONE";
  min: number | null;
  max: number | null;
  terms: ShortTerms;
}

const SHORT_FIELDS = [
  ["monthly1", "oneMonth"],
  ["monthly3", "threeMonth"],
  ["monthly6", "sixMonth"],
] as const;

/**
 * `forRent.monthly1/3/6` → per-month short-contract prices. They come as `{price}` (no type) or
 * null; a term counts when its price is above 0 (and its type, if any, is `AMOUNT`).
 */
export function mapShortTerms(forRent: RawForRent | null | undefined): MappedShortPrice {
  const terms: ShortTerms = {};
  for (const [field, term] of SHORT_FIELDS) {
    const raw = forRent?.[field];
    const type = text(raw?.type) ?? "AMOUNT";
    const price = normalizePrice({ type, minPrice: raw?.price, maxPrice: raw?.price });
    if (price.type === "AMOUNT" && price.min !== null) terms[term] = price;
  }
  const ranges = Object.values(terms);
  if (ranges.length === 0) return { type: "NONE", min: null, max: null, terms: {} };
  return {
    type: "AMOUNT",
    min: Math.min(...ranges.map((r) => r.min as number)),
    max: Math.max(...ranges.map((r) => r.max ?? (r.min as number))),
    terms,
  };
}

/**
 * CONDO and HOME as is; another kind takes the type of its `ph-condo` / `ph-home` search, else it
 * is a business space (the `ph-business` search returns APARTMENT and FACTORY).
 */
export function propertyhubPropertyType(
  raw: string | null | undefined,
  searches: readonly string[] = [],
): PropertyType {
  if (raw === "CONDO" || raw === "HOME") return raw;
  // Other kinds (TWIN_HOUSE, TOWNHOME, APARTMENT, FACTORY, …): the type of the search they came from.
  for (const search of PROPERTYHUB_SEARCHES) {
    if (searches.includes(search.key) && search.propertyType !== "BUSINESS") {
      return search.propertyType;
    }
  }
  return "BUSINESS";
}

/**
 * `"Muang Chiang Mai Chiang Mai"` → district `"Muang Chiang Mai"`, province `"Chiang Mai"`.
 * Only Chiang Mai is recognised; another trailing province gives `{district: null, province:
 * null, outside: true}`.
 */
export function parseAddress(address: string | null | undefined): {
  district: string | null;
  province: string | null;
  outside: boolean;
} {
  const value = oneLine(address);
  if (!value) return { district: null, province: null, outside: false };
  if (value === CHIANG_MAI) return { district: null, province: CHIANG_MAI, outside: false };
  if (value.endsWith(` ${CHIANG_MAI}`)) {
    return {
      district: value.slice(0, -CHIANG_MAI.length).trim() || null,
      province: CHIANG_MAI,
      outside: false,
    };
  }
  return { district: null, province: null, outside: true };
}

/** Every zone with a distance (areas, schools, hospitals, …), nearest first. */
export function mapNearbyZones(zones: ListingDetail["nearbyZones"]): NearbyZone[] {
  return Object.values(zones ?? {})
    .flatMap((list) => list ?? [])
    .filter((zone): zone is RawNearbyZone & { distance: number } => zone.distance != null)
    .toSorted((a, b) => a.distance - b.distance)
    .slice(0, MAX_NEARBY_ZONES)
    .map((zone) => ({
      name: zone.name.trim(),
      zoneType: zone.zoneType ?? null,
      distance: zone.distance,
    }));
}

/** The subdistrict, when propertyhub names exactly one. */
function subdistrictOf(zones: ListingDetail["nearbyZones"]): string | null {
  const list = zones?.SUBDISTRICT ?? [];
  return list.length === 1 ? text(list[0]?.name) : null;
}

export function mapPictures(images: ListingDetail["images"]): ListingPicture[] {
  return (images ?? [])
    .map((image) => text(image.pictureUrl))
    .filter((path): path is string => path !== null)
    .map((path) => ({ path, caption: null }));
}

function mapAmenities(amenities: ListingDetail["amenities"]): ListingAmenities {
  const out: ListingAmenities = {};
  for (const [key, value] of Object.entries(amenities ?? {})) {
    if (key.startsWith("has") && typeof value === "boolean") out[key] = value;
  }
  return out;
}

/** One room: the unit itself (condo `roomInformation`, house `landAndHouseInformation`). */
function mapRoom(detail: ListingDetail, daily: PriceRange, monthly: PriceRange): ListingRoom {
  const room = detail.roomInformation;
  const house = detail.landAndHouseInformation;
  const roomType = text(room?.roomType) ?? text(house?.roomType);
  const size = toInt(room?.roomArea ?? house?.usableArea);
  return {
    name: roomType,
    type: roomType,
    minSize: size,
    maxSize: size,
    daily,
    monthly,
    available: null,
  };
}

export interface ToRowOptions {
  /** Keys of the searches the listing was seen in (→ `source_searches`). */
  searches: readonly string[];
  /** The run's start time (→ `first_seen_at` / `last_seen_at`). */
  now: Date;
  /** When the detail was fetched (cache entry time); defaults to `now`. */
  detailFetchedAt?: Date;
}

/** Maps a validated detail to a `listings` row. */
export function toListingRow(detail: ListingDetail, options: ToRowOptions): MappedListing {
  const { searches, now, detailFetchedAt = now } = options;
  const project = detail.project;
  const location = normalizeLocation(detail.location) ?? normalizeLocation(project?.location);
  const forRent = detail.price.forRent;
  const daily = mapPrice(forRent?.daily, "NO_DAILY_RENTAL");
  const monthly = mapPrice(forRent?.monthly, "NO_MONTHLY_RENTAL");
  const short = mapShortTerms(forRent);
  const pictures = mapPictures(detail.images);

  const address = parseAddress(text(detail.address) ?? project?.address);
  const provinceCode = project?.provinceCode ?? null;
  const outsideChiangMai =
    provinceCode !== null ? provinceCode !== CHIANG_MAI_PROVINCE_CODE : address.outside;

  const title = oneLine(detail.title);
  const projectName = oneLine(project?.nameEnglish) ?? oneLine(project?.name);
  const propertyType = propertyhubPropertyType(detail.propertyType, searches);
  const name = (propertyType === "CONDO" ? projectName : null) ?? title ?? detail.slug;

  const row: ListingRow = {
    id: PROPERTYHUB_ID_PREFIX + detail.id,
    source: "propertyhub",
    propertyType,
    slug: detail.slug,
    slugTh: text(detail.languages?.th),
    name: redactContacts(name),
    title: redactContacts(title),

    province: address.province ?? (provinceCode === CHIANG_MAI_PROVINCE_CODE ? CHIANG_MAI : null),
    district: address.district,
    subdistrict: subdistrictOf(detail.nearbyZones),
    road: null,
    street: null,
    houseNumber: null,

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
    rooms: [mapRoom(detail, daily, monthly)],
    amenities: mapAmenities(detail.amenities),
    fees: {},
    nearbyZones: mapNearbyZones(detail.nearbyZones),

    contacts: normalizeContacts(detail.contactInformation),
    description: redactContacts(text(detail.detail)),
    sponsorPackage: null,
    reviewScore: null,
    reviewCount: 0,
    totalViews: toInt(detail.totalView),

    sourceSearches: [...searches],

    renthubUpdatedAt: toDate(detail.updatedAt),
    renthubRefreshedAt: toDate(detail.refreshedAt),
    detailFetchedAt,
    firstSeenAt: now,
    lastSeenAt: now,
    deletedAt: null,
  };

  return { row, noLocation: location === null, outsideChiangMai };
}
