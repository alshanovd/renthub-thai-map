"use client";

import { RotateCw } from "lucide-react";
import { useMemo } from "react";

import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { matchesSearch } from "@/lib/listings/filter";
import type { PriceMode } from "@/lib/listings/types";
import { computeTabCounts, computeVisibleItems, mapEmptyState } from "@/lib/listings/visible";
import { useCard, useNoLocation, usePins, useSelectedPin } from "@/lib/queries";
import { type ListTab, useMapUi } from "@/lib/store";
import { useApplySearch } from "@/lib/use-apply-search";

import { VirtualCardList } from "./virtual-card-list";

type ListPanelProps = {
  mode: PriceMode;
  /** Favorite ids in display order (newest added first). */
  favoriteIds: readonly string[];
  onToggleFavorite?: (id: string, memberIds: readonly string[]) => void;
};

const TABS: { value: ListTab; label: string }[] = [
  { value: "map", label: "On map" },
  { value: "favorites", label: "Favorites" },
  { value: "nolocation", label: "No location" },
];

const EMPTY: Record<Exclude<ListTab, "map">, string> = {
  favorites: "No favorites yet. Tap ♥ on a listing to keep it here.",
  nolocation: "Every listing that matches the search has a location.",
};

const isListTab = (value: string): value is ListTab => TABS.some((tab) => tab.value === value);

/**
 * Left panel: tabs "On map" / "Favorites" / "No location" and the cards of the active tab.
 * Card ids come from the pins (On map), the favorites, or the no-location pages; each card
 * fetches its own data. Only the active tab's list is mounted, and it's virtualized
 * (`VirtualCardList`). It only *reads* the map bounds; it never moves the map.
 */
export function ListPanel({ mode, favoriteIds, onToggleFavorite }: ListPanelProps) {
  const activeTab = useMapUi((s) => s.activeTab);
  const setTab = useMapUi((s) => s.setTab);
  const bounds = useMapUi((s) => s.bounds);
  const selectedId = useMapUi((s) => s.selectedId);
  const { applied: search, switchMode } = useApplySearch();
  const pinsState = usePins();
  const selectedPin = useSelectedPin(mode);
  const { data: selectedCard } = useCard(selectedId);
  // A kept selection that fails the search is labelled "Hidden by filters", not "Outside map view".
  const selectedHidden =
    selectedCard !== undefined && selectedCard !== null && !matchesSearch(selectedCard, search);
  const noLocation = useNoLocation(search, activeTab === "nolocation");

  const listReady = pinsState.loaded && !pinsState.isFetching;

  const noLocationIds = useMemo(
    () => noLocation.data?.pages.flatMap((page) => page.listings.map((card) => card.id)) ?? [],
    [noLocation.data],
  );
  const items = useMemo(
    () =>
      computeVisibleItems({
        tab: activeTab,
        pins: pinsState.pins,
        bounds,
        selectedId,
        selectedPin,
        selectedHidden,
        favoriteIds,
        noLocationIds,
      }),
    [
      activeTab,
      pinsState.pins,
      bounds,
      selectedId,
      selectedPin,
      selectedHidden,
      favoriteIds,
      noLocationIds,
    ],
  );
  const mapEmpty = mapEmptyState({
    search,
    modeHasPrices: pinsState.modeHasPrices,
    total: pinsState.total,
    noLocationTotal: pinsState.noLocationTotal,
  });
  const counts = useMemo(
    () =>
      computeTabCounts({
        pins: pinsState.pins,
        bounds,
        favoriteIds,
        noLocationTotal: pinsState.noLocationTotal,
      }),
    [pinsState.pins, bounds, favoriteIds, pinsState.noLocationTotal],
  );
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);

  /** Shown instead of the grid when it's empty and the reason is loading, not "no results". */
  const loadingText = (tab: ListTab): string | null => {
    if (tab === "map") {
      if (bounds === null) return "Loading map…";
      // Also while a pan/filter refetch runs: the old pins may simply not cover the new view.
      if (!pinsState.loaded || pinsState.isFetching) return "Loading listings…";
    }
    if (tab === "nolocation" && noLocation.isPending) return "Loading listings…";
    return null;
  };

  const countLabel = (tab: ListTab): string => {
    if (tab === "map" && (bounds === null || !pinsState.loaded)) return "";
    if (tab === "nolocation" && pinsState.noLocationTotal === null) return "";
    return `(${String(counts[tab])})`;
  };

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => {
        if (isListTab(value)) setTab(value);
      }}
      className="h-full min-h-0 gap-0"
    >
      <div className="shrink-0 border-b p-2">
        <TabsList className="w-full">
          {TABS.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value}>
              {tab.label}
              <span className="text-muted-foreground tabular-nums">{countLabel(tab.value)}</span>
            </TabsTrigger>
          ))}
        </TabsList>
        {pinsState.error ? (
          <p
            role="alert"
            className="mt-2 flex items-center justify-center gap-1.5 text-xs text-muted-foreground"
          >
            Couldn&apos;t load listings ·
            <button
              type="button"
              onClick={pinsState.refetch}
              className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
            >
              <RotateCw className="size-3" aria-hidden />
              Retry
            </button>
          </p>
        ) : null}
      </div>
      {TABS.map((tab) => (
        <TabsContent key={tab.value} value={tab.value} className="flex min-h-0 flex-col">
          {tab.value === activeTab ? (
            <VirtualCardList
              items={items}
              markNoLocation={tab.value === "favorites"}
              mode={mode}
              favoriteSet={favoriteSet}
              onToggleFavorite={onToggleFavorite}
              loading={loadingText(tab.value)}
              empty={
                tab.value === "map" ||
                (tab.value === "nolocation" && pinsState.modeHasPrices === false) ? (
                  <MapEmpty
                    text={mapEmpty.text}
                    switchTo={mapEmpty.switchTo}
                    onSwitch={switchMode}
                  />
                ) : (
                  EMPTY[tab.value]
                )
              }
              listReady={listReady}
              hasMore={tab.value === "nolocation" && noLocation.hasNextPage}
              loadingMore={noLocation.isFetchingNextPage}
              onLoadMore={() => void noLocation.fetchNextPage()}
            />
          ) : null}
        </TabsContent>
      ))}
    </Tabs>
  );
}

const MODE_NAMES: Record<PriceMode, string> = {
  day: "Per day",
  month: "Per month",
  short: "Short contract",
};

/** The empty On map tab: why it's empty and, when the mode is the reason, a mode switch. */
function MapEmpty({
  text,
  switchTo,
  onSwitch,
}: {
  text: string;
  switchTo: PriceMode | null;
  onSwitch: (mode: PriceMode) => void;
}) {
  return (
    <div className="flex flex-col items-center gap-3">
      <p>{text}</p>
      {switchTo ? (
        <Button size="sm" variant="outline" onClick={() => onSwitch(switchTo)}>
          Switch to {MODE_NAMES[switchTo]}
        </Button>
      ) : null}
    </div>
  );
}
