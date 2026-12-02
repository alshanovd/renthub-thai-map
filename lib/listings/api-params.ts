/**
 * Query-string helpers for the data API (`/api/pins`, `/api/listings`,
 * `/api/listings/no-location`). Shared by the client (building URLs) and the route handlers
 * (parsing), so it must not import the DB.
 */
import { z } from "zod";

import type { Bounds } from "@/lib/store";

import {
  allSources,
  allTypes,
  LISTING_SOURCES,
  normalizeSources,
  normalizeTypes,
  TYPE_KEYS,
} from "./facets";
import { DEFAULT_SEARCH, type Search } from "./filter";
import { clampMax, PRICE_MODES, PRICE_RANGE, SORT_ORDERS } from "./search-range";

/** Invalid API input; route handlers turn it into `400 { error }`. */
export class ParamError extends Error {
  override name = "ParamError";
}

/** Thailand's bounding box; bboxes are clamped to it. */
export const THAILAND: Readonly<Bounds> = { south: 5.5, west: 97.3, north: 20.6, east: 105.7 };

/** Max ids per `/api/listings?ids=` request. */
export const MAX_CARD_IDS = 100;

/** `/api/listings/no-location` page size. */
export const NO_LOCATION_LIMIT = { min: 1, max: 50, default: 20 } as const;

const round5 = (value: number) => Math.round(value * 1e5) / 1e5;

/** `a,b` → a list of `values` (empty parts are ignored; an empty list means all). */
const listOf = <T extends string>(values: readonly [T, ...T[]]) =>
  z
    .string()
    .transform((value) =>
      value
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.enum(values)));

const searchSchema = z.object({
  mode: z.enum(PRICE_MODES).optional(),
  max: z
    .string()
    .regex(/^\d{1,9}$/, "max must be a non-negative integer")
    .transform(Number)
    .optional(),
  call: z.enum(["1", "0", "true", "false"]).optional(),
  sort: z.enum(SORT_ORDERS).optional(),
  types: listOf(TYPE_KEYS).optional(),
  sources: listOf(LISTING_SOURCES).optional(),
});

const optionalParam = (params: URLSearchParams, name: string) => params.get(name) ?? undefined;

/**
 * `mode`, `max`, `call`, `sort`, `types`, `sources` → `Search`. Defaults: `day`, no limit, no
 * call-for-price, `price-asc`, every type, both sources. `max` is clamped like the page URL
 * (`clampMax`): at or above the top of the mode's range it means no limit. `types` / `sources`
 * are comma-separated (`types=condo,house`); empty means all. Unknown values throw `ParamError`.
 */
export function searchFromParams(params: URLSearchParams): Search {
  const parsed = searchSchema.safeParse({
    mode: optionalParam(params, "mode"),
    max: optionalParam(params, "max"),
    call: optionalParam(params, "call"),
    sort: optionalParam(params, "sort"),
    types: optionalParam(params, "types"),
    sources: optionalParam(params, "sources"),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const name = issue.path.length > 0 ? String(issue.path[0]) : "search";
    throw new ParamError(`invalid ${name}: ${issue.message}`);
  }
  const { mode = DEFAULT_SEARCH.mode, max, call, sort = DEFAULT_SEARCH.sort } = parsed.data;
  return {
    mode,
    max: max === undefined ? Number.POSITIVE_INFINITY : clampMax(max, mode),
    call: call === undefined ? DEFAULT_SEARCH.call : call === "1" || call === "true",
    sort,
    types: normalizeTypes(parsed.data.types ?? []),
    sources: normalizeSources(parsed.data.sources ?? []),
  };
}

/**
 * `Search` → `mode`, `max`, `call`, `sort`, then `types` / `sources` only when they filter, in
 * this order and canonical form, so equal searches give equal URLs (cache keys). No limit is
 * written as the top of the range.
 */
export function searchToParams(search: Search): URLSearchParams {
  const max = clampMax(search.max, search.mode);
  const params = new URLSearchParams({
    mode: search.mode,
    max: String(max === Number.POSITIVE_INFINITY ? PRICE_RANGE[search.mode].max : max),
    call: search.call ? "1" : "0",
    sort: search.sort,
  });
  const types = normalizeTypes(search.types);
  if (!allTypes(types)) params.set("types", types.join(","));
  const sources = normalizeSources(search.sources);
  if (!allSources(sources)) params.set("sources", sources.join(","));
  return params;
}

/** `south,west,north,east` with 5 decimals. */
export function bboxToParam(bounds: Bounds): string {
  return [bounds.south, bounds.west, bounds.north, bounds.east]
    .map((value) => round5(value).toFixed(5))
    .join(",");
}

/**
 * Parses `south,west,north,east`, rounds to 5 decimals and clamps to Thailand. Throws
 * `ParamError` for malformed numbers, south ≥ north, west > east (antimeridian) or a box that
 * doesn't overlap Thailand.
 */
export function bboxFromParam(value: string | null): Bounds {
  if (value === null || value.trim() === "") throw new ParamError("bbox is required");
  const parts = value.split(",");
  if (parts.length !== 4) throw new ParamError("bbox must be south,west,north,east");
  const numbers = parts.map((part) => (part.trim() === "" ? Number.NaN : Number(part)));
  if (!numbers.every(Number.isFinite)) throw new ParamError("bbox values must be finite numbers");
  const [south, west, north, east] = numbers.map(round5);
  if (south >= north) throw new ParamError("bbox south must be less than north");
  if (west > east) throw new ParamError("bbox crossing the antimeridian is not supported");
  const clamped = {
    south: Math.max(south, THAILAND.south),
    west: Math.max(west, THAILAND.west),
    north: Math.min(north, THAILAND.north),
    east: Math.min(east, THAILAND.east),
  };
  if (clamped.south >= clamped.north || clamped.west >= clamped.east) {
    throw new ParamError("bbox is outside Thailand");
  }
  return clamped;
}

/** Grid step (degrees) for `snapBounds`: 0.005° at zoom 14, doubling per zoom level out. */
export function snapStep(zoom: number): number {
  const level = Math.min(16, Math.max(8, Math.floor(Number.isFinite(zoom) ? zoom : 8)));
  return 0.005 * 2 ** (14 - level);
}

/**
 * Expands the visible bounds by 25% on each side, snaps them outwards to a zoom-dependent grid
 * and clamps them to Thailand, so nearby pans give the same bbox (and cache key). Returns null
 * when the bounds don't overlap Thailand or cross the antimeridian.
 */
export function snapBounds(bounds: Bounds, zoom: number): Bounds | null {
  if (bounds.west > bounds.east || bounds.south > bounds.north) return null;
  const step = snapStep(zoom);
  const latPad = (bounds.north - bounds.south) * 0.25;
  const lngPad = (bounds.east - bounds.west) * 0.25;
  // `- 1e-9`/`+ 1e-9` keep values that are already on the grid from moving a whole step.
  const down = (value: number) => round5(Math.floor(value / step + 1e-9) * step);
  const up = (value: number) => round5(Math.ceil(value / step - 1e-9) * step);
  const snapped = {
    south: Math.max(THAILAND.south, down(bounds.south - latPad)),
    west: Math.max(THAILAND.west, down(bounds.west - lngPad)),
    north: Math.min(THAILAND.north, up(bounds.north + latPad)),
    east: Math.min(THAILAND.east, up(bounds.east + lngPad)),
  };
  if (snapped.south >= snapped.north || snapped.west >= snapped.east) return null;
  return snapped;
}

const idSchema = z.string().regex(/^[\w-]{1,64}$/);

/** `a,b,c` → unique ids (1–`max`, each `[\w-]{1,64}`), in first-seen order. */
export function idsFromParam(value: string | null, max = MAX_CARD_IDS): string[] {
  const ids = [
    ...new Set(
      (value ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
  if (ids.length === 0 || ids.length > max) {
    throw new ParamError(`ids must be 1–${String(max)} comma-separated listing ids`);
  }
  if (!ids.every((id) => idSchema.safeParse(id).success)) {
    throw new ParamError("ids must match [A-Za-z0-9_-]{1,64}");
  }
  return ids;
}

/** A listing id: renthub ids are digit strings, propertyhub ids are `ph-<digits>`. */
export const LISTING_ID_RE = /^(ph-)?\d{1,12}$/;
export const listingIdSchema = z.string().regex(LISTING_ID_RE);

/** Validates one listing id (e.g. `?id=` or a JSON body's `id`); throws `ParamError`. */
export function listingIdFrom(value: unknown): string {
  const parsed = listingIdSchema.safeParse(value);
  if (!parsed.success) throw new ParamError("id must be a listing id like 123 or ph-123");
  return parsed.data;
}

/** Opaque paging cursor: base64url of the offset. */
export function encodeCursor(offset: number): string {
  const bytes = new TextEncoder().encode(String(offset));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Inverse of `encodeCursor`; null/empty means offset 0. Throws `ParamError` when malformed. */
export function decodeCursor(cursor: string | null): number {
  if (cursor === null || cursor === "") return 0;
  if (!/^[\w-]{1,16}$/.test(cursor)) throw new ParamError("invalid cursor");
  let text: string;
  try {
    text = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
  } catch {
    throw new ParamError("invalid cursor");
  }
  if (!/^\d{1,6}$/.test(text)) throw new ParamError("invalid cursor");
  return Number(text);
}

/** `limit` for the no-location page: 1–50, default 20. */
export function limitFromParam(value: string | null): number {
  if (value === null || value === "") return NO_LOCATION_LIMIT.default;
  if (!/^\d{1,3}$/.test(value)) throw new ParamError("limit must be an integer");
  const limit = Number(value);
  if (limit < NO_LOCATION_LIMIT.min || limit > NO_LOCATION_LIMIT.max) {
    throw new ParamError(
      `limit must be ${String(NO_LOCATION_LIMIT.min)}–${String(NO_LOCATION_LIMIT.max)}`,
    );
  }
  return limit;
}
