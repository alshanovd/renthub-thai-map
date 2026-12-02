import type { Bounds, ListTab } from "@/lib/store";

import { allSources, allTypes, TYPE_LABELS } from "./facets";
import { inBounds, type SearchFilter } from "./filter";
import type { Pin, PriceMode } from "./types";

/**
 * Why the selected listing is kept in the On map list although it isn't among the pins in view:
 * `outside` the visible map area, or `filtered` out by the active search.
 */
export type KeptReason = "outside" | "filtered";

/** Badge text of a kept selection. */
export const KEPT_LABELS: Record<KeptReason, string> = {
  outside: "Outside map view",
  filtered: "Hidden by filters",
};

/**
 * One card in the list, by id (the card fetches its own data). `kept`: why the selected listing
 * is kept although it isn't among the pins in view (null otherwise, or when no badge applies). `pin`: its map pin
 * when known (the skeleton shows its price).
 */
export type VisibleItem = { id: string; kept: KeptReason | null; pin: Pin | null };

export type VisibleInput = {
  tab: ListTab;
  /** Pins of the (expanded) loaded area, in the server's sort order. */
  pins: readonly Pin[];
  /** Visible map area; null until the map reports it. */
  bounds: Bounds | null;
  selectedId: string | null;
  /** The selection as a pin, from its card data (may be filtered out); null if unknown. */
  selectedPin: Pin | null;
  /**
   * The selected listing fails the active search (`matchesSearch` on its card): kept as
   * `filtered` rather than `outside`. A selection found among the loaded pins passes it anyway.
   */
  selectedHidden?: boolean;
  /** Favorite ids, in display order. */
  favoriteIds: readonly string[];
  /** Ids of the loaded No location pages, in sort order. */
  noLocationIds: readonly string[];
};

const item = (id: string, pin: Pin | null = null, kept: KeptReason | null = null): VisibleItem => ({
  id,
  kept,
  pin,
});

/** Pins inside the actual (unexpanded) visible bounds, keeping their order. */
export function pinsInView(pins: readonly Pin[], bounds: Bounds | null): Pin[] {
  return bounds ? pins.filter((pin) => inBounds(pin, bounds)) : [];
}

/**
 * The cards of the active tab.
 * - `map`: pins inside `bounds`, in the server's order. The selected listing (when its location
 *   is known, from the loaded pins or its card) is prepended when it isn't among them, with
 *   its `keptReason`.
 * - `favorites`: every favorite id once, in favorite order (search and bounds ignored).
 * - `nolocation`: the loaded no-location ids.
 */
export function computeVisibleItems(input: VisibleInput): VisibleItem[] {
  const { tab, pins, bounds, selectedId } = input;

  if (tab === "nolocation") return input.noLocationIds.map((id) => item(id));

  if (tab === "favorites") return [...new Set(input.favoriteIds)].map((id) => item(id));

  const inView = pinsInView(pins, bounds).map((pin) => item(pin.id, pin));
  if (selectedId === null || inView.some((v) => v.id === selectedId)) return inView;
  const loaded = pins.find((pin) => pin.id === selectedId);
  const selected = loaded ?? (input.selectedPin?.id === selectedId ? input.selectedPin : null);
  if (!selected) return inView;
  return [item(selected.id, selected, keptReason(selected, !loaded, input)), ...inView];
}

/**
 * Badge of a kept selection: `filtered` when it isn't among the loaded pins and fails the
 * search; `outside` when it's off the visible area (or the area is unknown); otherwise none
 * (inside the view and matching, e.g. a group member whose group is drawn as another member).
 */
function keptReason(
  selected: Pin,
  notLoaded: boolean,
  input: Pick<VisibleInput, "bounds" | "selectedHidden">,
): KeptReason | null {
  if (notLoaded && input.selectedHidden) return "filtered";
  if (input.bounds === null || !inBounds(selected, input.bounds)) return "outside";
  return null;
}

/** Tab badge counts: pins in view (without the kept selection), favorites, no-location total. */
export function computeTabCounts(input: {
  pins: readonly Pin[];
  bounds: Bounds | null;
  favoriteIds: readonly string[];
  noLocationTotal: number | null;
}): Record<ListTab, number> {
  return {
    map: pinsInView(input.pins, input.bounds).length,
    favorites: new Set(input.favoriteIds).size,
    nolocation: input.noLocationTotal ?? 0,
  };
}

/** Narrowest list (px, scroll element's client width) that still shows two cards per row. */
export const TWO_COLUMN_MIN_WIDTH = 320;

/** Cards per list row for a list `width` (0 = not measured yet: assume the usual two). */
export function listColumns(width: number): 1 | 2 {
  return width === 0 || width >= TWO_COLUMN_MIN_WIDTH ? 2 : 1;
}

/** `items` grouped into rows of `columns` (the last row may be shorter). */
export function chunkRows<T>(items: readonly T[], columns: number): T[][] {
  const size = Math.max(1, Math.floor(columns));
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

/** Index of the row holding the item with `id`, or -1 when it isn't in the list. */
export function rowIndexOf(items: readonly VisibleItem[], id: string, columns: number): number {
  const index = items.findIndex((entry) => entry.id === id);
  return index < 0 ? -1 : Math.floor(index / Math.max(1, Math.floor(columns)));
}

const MODE_PRICE_NAMES: Record<PriceMode, string> = {
  day: "a daily price",
  month: "a monthly price",
  short: "a short-contract price",
};

/** `propertyhub condo/house`, `renthub`, `hotel` or `""` (no type or source filter). */
function selectionLabel(search: SearchFilter): string {
  const parts: string[] = [];
  if (!allSources(search.sources)) parts.push(search.sources.join("/"));
  if (!allTypes(search.types)) {
    parts.push(search.types.map((key) => TYPE_LABELS[key].toLowerCase()).join("/"));
  }
  return parts.join(" ");
}

/** What the empty On map tab says, and the price mode it offers to switch to (if any). */
export type MapEmptyState = { text: string; switchTo: PriceMode | null };

/**
 * The empty On map tab's message, from the pins response's totals:
 * - the type/source selection has no amount in this mode (`modeHasPrices` false, e.g.
 *   propertyhub in Per day, which has a few call-for-price listings at most): say so and offer
 *   Per month;
 * - nothing on the whole map matches: raise the max price (or see the No location tab);
 * - otherwise the area is empty: zoom out or raise the max price.
 */
export function mapEmptyState(input: {
  search: SearchFilter;
  /** From the pins response; null until loaded. */
  modeHasPrices: boolean | null;
  total: number | null;
  noLocationTotal: number | null;
}): MapEmptyState {
  const { search, modeHasPrices, total, noLocationTotal } = input;
  if (modeHasPrices === false) {
    const label = selectionLabel(search);
    return {
      text: `No ${label ? `${label} ` : ""}listing has ${MODE_PRICE_NAMES[search.mode]}.`,
      switchTo: search.mode === "month" ? null : "month",
    };
  }
  if (total === 0) {
    const elsewhere =
      noLocationTotal !== null && noLocationTotal > 0
        ? ` ${String(noLocationTotal)} without a location are in the No location tab.`
        : "";
    return {
      text: `Nothing on the map matches the filters. Raise the max price.${elsewhere}`,
      switchTo: null,
    };
  }
  return { text: "Nothing in this area. Zoom out or raise the max price.", switchTo: null };
}
