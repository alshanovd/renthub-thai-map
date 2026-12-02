import {
  createParser,
  createSerializer,
  parseAsArrayOf,
  parseAsInteger,
  parseAsStringLiteral,
} from "nuqs";
import { create } from "zustand";

import {
  allSources,
  allTypes,
  LISTING_SOURCES,
  type ListingSource,
  normalizeSources,
  normalizeTypes,
  TYPE_KEYS,
  type TypeKey,
} from "@/lib/listings/facets";
import { DEFAULT_SEARCH, type Search, type SortOrder } from "@/lib/listings/filter";
import { clampMax, PRICE_MODES, PRICE_RANGE, SORT_ORDERS } from "@/lib/listings/search-range";
import type { PriceMode } from "@/lib/listings/types";

// Re-exported: the search's ranges and clamping live in a server-safe module (no nuqs).
export { clampMax, PRICE_MODES, PRICE_RANGE, SORT_ORDERS };

/** `call=1` / `call=0` (also accepts `true` / `false`). */
const parseAsFlag = createParser<boolean>({
  parse: (value) => {
    if (value === "1" || value === "true") return true;
    if (value === "0" || value === "false") return false;
    return null;
  },
  serialize: (value) => (value ? "1" : "0"),
});

/**
 * `nuqs` parsers for the applied search. They have no defaults on purpose: `max`'s default
 * depends on `mode`, so defaults and clamping are applied by `searchFromUrl` / `searchToUrl`.
 * `types` / `sources` are comma-separated lists (`types=condo,house`).
 */
export const searchParsers = {
  mode: parseAsStringLiteral(PRICE_MODES),
  max: parseAsInteger,
  call: parseAsFlag,
  sort: parseAsStringLiteral(SORT_ORDERS),
  types: parseAsArrayOf(parseAsStringLiteral(TYPE_KEYS)),
  sources: parseAsArrayOf(parseAsStringLiteral(LISTING_SOURCES)),
};

/** Client-only URL updates: no history entries, no server round trip. */
export const searchUrlOptions = { history: "replace", shallow: true } as const;

/** The search as read from / written to the URL; `null` means "absent" (the default). */
export type UrlSearch = {
  mode: PriceMode | null;
  max: number | null;
  call: boolean | null;
  sort: SortOrder | null;
  types: TypeKey[] | null;
  sources: ListingSource[] | null;
};

/** Fills in defaults (mode-dependent `max`, every type and source) and clamps `max`. */
export function searchFromUrl(url: UrlSearch): Search {
  const mode = url.mode ?? DEFAULT_SEARCH.mode;
  return {
    mode,
    max: url.max === null ? PRICE_RANGE[mode].default : clampMax(url.max, mode),
    call: url.call ?? DEFAULT_SEARCH.call,
    sort: url.sort ?? DEFAULT_SEARCH.sort,
    types: normalizeTypes(url.types ?? []),
    sources: normalizeSources(url.sources ?? []),
  };
}

/**
 * Leaves defaults out of the URL. "No limit" (`Infinity`) is written as the top of the range
 * (`max=3000` / `max=150000`), because an absent `max` already means the mode's default.
 * `types` / `sources` are omitted when everything is selected.
 */
export function searchToUrl(search: Search): UrlSearch {
  const { mode } = search;
  const max = clampMax(search.max, mode);
  const types = normalizeTypes(search.types);
  const sources = normalizeSources(search.sources);
  return {
    mode: mode === DEFAULT_SEARCH.mode ? null : mode,
    max:
      max === PRICE_RANGE[mode].default
        ? null
        : max === Number.POSITIVE_INFINITY
          ? PRICE_RANGE[mode].max
          : max,
    call: search.call === DEFAULT_SEARCH.call ? null : search.call,
    sort: search.sort === DEFAULT_SEARCH.sort ? null : search.sort,
    types: allTypes(types) ? null : types,
    sources: allSources(sources) ? null : sources,
  };
}

/** Query string for a search, e.g. `?mode=month&max=60000&call=1` (`""` for the defaults). */
export const serializeSearch = createSerializer(searchParsers);

/** Normalizes a search (clamped `max`, canonical type/source lists), so equal searches compare equal. */
export function normalizeSearch(search: Search): Search {
  return {
    ...search,
    max: clampMax(search.max, search.mode),
    types: normalizeTypes(search.types),
    sources: normalizeSources(search.sources),
  };
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** True when two searches select and order the same listings (`Infinity === Infinity` holds). */
export function sameSearch(a: Search, b: Search): boolean {
  return (
    a.mode === b.mode &&
    a.call === b.call &&
    a.sort === b.sort &&
    clampMax(a.max, a.mode) === clampMax(b.max, b.mode) &&
    sameList(normalizeTypes(a.types), normalizeTypes(b.types)) &&
    sameList(normalizeSources(a.sources), normalizeSources(b.sources))
  );
}

export function isDefaultSearch(search: Search): boolean {
  return sameSearch(search, DEFAULT_SEARCH);
}

type AppliedSearchStore = { search: Search; setSearch: (search: Search) => void };

/**
 * Mirror of the URL's applied search, kept in sync by `SearchUrlSync` (nuqs, under
 * `<Suspense>`). Reading it from a store instead of calling `useQueryStates` everywhere keeps
 * the app shell outside the Suspense boundary, so `/` stays prerendered.
 */
const useAppliedSearchStore = create<AppliedSearchStore>()((set, get) => ({
  search: DEFAULT_SEARCH,
  setSearch: (next) => {
    const search = normalizeSearch(next);
    if (!sameSearch(search, get().search)) set({ search });
  },
}));

/** The applied search and its setter (the URL follows via `SearchUrlSync`). */
export function useAppliedSearch(): [Search, (search: Search) => void] {
  const search = useAppliedSearchStore((s) => s.search);
  const setSearch = useAppliedSearchStore((s) => s.setSearch);
  return [search, setSearch];
}

/** Non-reactive access for sync code. */
export const appliedSearchStore = useAppliedSearchStore;
