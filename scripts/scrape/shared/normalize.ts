/**
 * Small pure normalizers shared by every source's mapping (prices, coordinates, text, dates).
 */
import type { PriceRange } from "@/lib/db/schema";

/** Thailand's bounding box (generous). Coordinates outside it are treated as missing. */
export const THAILAND_BBOX = { minLat: 5, maxLat: 21, minLng: 97, maxLng: 106 } as const;

/** A source's raw price range (`minPrice`/`maxPrice` may be 0 or null when not an amount). */
export type RawPriceRange = {
  type: string;
  minPrice?: number | null;
  maxPrice?: number | null;
};

/** Recursively removes every `__typename` key. */
export function stripTypename<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => stripTypename(item)) as T;
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (key !== "__typename") out[key] = stripTypename(item);
    }
    return out as T;
  }
  return value;
}

/** Rounds a finite number; anything else becomes null. */
export const toInt = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? Math.round(n) : null;

/** `min`/`max` are kept only for `AMOUNT` prices with a positive minimum. */
export function normalizePrice(price: RawPriceRange | null | undefined): PriceRange {
  const type = price?.type ?? "UNKNOWN";
  const min = toInt(price?.minPrice);
  if (type !== "AMOUNT" || min === null || min <= 0) return { type, min: null, max: null };
  const max = toInt(price?.maxPrice);
  return { type, min, max: max !== null && max >= min ? max : min };
}

/** Returns `{lat, lng}` only for a real coordinate inside Thailand. */
export function normalizeLocation(
  location: { lat?: number | null; lng?: number | null } | null | undefined,
): { lat: number; lng: number } | null {
  if (!location) return null;
  const { lat, lng } = location;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const { minLat, maxLat, minLng, maxLng } = THAILAND_BBOX;
  if (lat < minLat || lat > maxLat || lng < minLng || lng > maxLng) return null;
  return { lat, lng };
}

/** Trims; empty strings become null. */
export const text = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

/** Parses an ISO string; invalid or empty values become null. */
export const toDate = (value: string | null | undefined) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};
