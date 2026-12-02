/**
 * The search's facet filters: property types (`types=`) and sources (`sources=`). Dependency-free
 * and server-safe: shared by the page URL, the data API (zod + SQL) and the client filter.
 */
import { LISTING_SOURCES, type ListingSource } from "@/lib/db/sources";

import type { PropertyType } from "./types";

export { LISTING_SOURCES, type ListingSource };

/** Property-type filter values, in display (and canonical URL) order. */
export const TYPE_KEYS = ["apartment", "hotel", "condo", "house", "business"] as const;
export type TypeKey = (typeof TYPE_KEYS)[number];

/** DB `property_type` of each filter value. */
export const TYPE_DB: Record<TypeKey, PropertyType> = {
  apartment: "APARTMENT",
  hotel: "HOTEL",
  condo: "CONDO",
  house: "HOME",
  business: "BUSINESS",
};

export const TYPE_LABELS: Record<TypeKey, string> = {
  apartment: "Apartment",
  hotel: "Hotel",
  condo: "Condo",
  house: "House",
  business: "Business",
};

/** Listings without a `property_type` (renthub rows scraped before it existed) are apartments. */
export const DEFAULT_PROPERTY_TYPE: PropertyType = "APARTMENT";

const TYPE_BY_DB = new Map<string, TypeKey>(TYPE_KEYS.map((key) => [TYPE_DB[key], key] as const));

/** The filter value of a listing's `property_type` (null → apartment; unknown → null). */
export function typeKeyOf(propertyType: string | null): TypeKey | null {
  return TYPE_BY_DB.get(propertyType ?? DEFAULT_PROPERTY_TYPE) ?? null;
}

/** Badge text of a listing's `property_type` (null → Apartment). */
export function propertyTypeLabel(propertyType: string | null): string | null {
  const key = typeKeyOf(propertyType);
  return key === null ? null : TYPE_LABELS[key];
}

/**
 * Keeps the known values of `all`, de-duplicated, in `all`'s order. An empty (or all-unknown)
 * selection means everything, so the result is never empty.
 */
function canonical<T extends string>(all: readonly T[], values: readonly string[]): T[] {
  const picked = all.filter((value) => values.includes(value));
  return picked.length === 0 ? [...all] : picked;
}

export const normalizeTypes = (values: readonly string[]): TypeKey[] =>
  canonical(TYPE_KEYS, values);
export const normalizeSources = (values: readonly string[]): ListingSource[] =>
  canonical(LISTING_SOURCES, values);

/** True when every type is selected (no type filter). */
export const allTypes = (types: readonly string[]): boolean =>
  TYPE_KEYS.every((key) => types.includes(key));
/** True when both sources are selected (no source filter). */
export const allSources = (sources: readonly string[]): boolean =>
  LISTING_SOURCES.every((source) => sources.includes(source));

/**
 * The type filter's click rule, the same on desktop (dropdown) and mobile (chips). With every
 * type on ("All types", no filter) no single type shows as picked, and picking one shows only
 * that type. After that, a pick adds or removes its type; removing the last one, or adding the
 * last missing one, goes back to all types.
 */
export function toggleType(types: readonly TypeKey[], key: TypeKey): TypeKey[] {
  if (allTypes(types)) return [key];
  return normalizeTypes(
    types.includes(key) ? types.filter((type) => type !== key) : [...types, key],
  );
}

/** True when `key` shows as picked in the type filter (never while all types are on). */
export const typePicked = (types: readonly TypeKey[], key: TypeKey): boolean =>
  !allTypes(types) && types.includes(key);

export const SOURCE_LABELS: Record<ListingSource, string> = {
  renthub: "renthub",
  propertyhub: "propertyhub",
};
