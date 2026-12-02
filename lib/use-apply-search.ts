"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { matchesSearch, type Search } from "@/lib/listings/filter";
import type { PriceMode } from "@/lib/listings/types";
import { cachedCard } from "@/lib/queries";
import { appliedSearchStore, PRICE_RANGE, useAppliedSearch } from "@/lib/search-params";
import { useMapUi } from "@/lib/store";

/**
 * The applied search with the setters the search controls use:
 * - `apply` sets a search and keeps the selection only if it still passes the new filter,
 *   judged on its cached card (a selection whose card isn't loaded yet is kept);
 * - `switchMode` changes the price mode, resetting the max to that mode's default.
 */
export function useApplySearch() {
  const [applied, setApplied] = useAppliedSearch();
  const queryClient = useQueryClient();

  const apply = useCallback(
    (next: Search) => {
      setApplied(next);
      const { selectedId, select } = useMapUi.getState();
      if (selectedId === null) return;
      const listing = cachedCard(queryClient, selectedId);
      if (listing === undefined) return;
      if (listing === null || listing.deleted || !matchesSearch(listing, next)) select(null, null);
    },
    [setApplied, queryClient],
  );

  const switchMode = useCallback(
    (mode: PriceMode) => {
      const current = appliedSearchStore.getState().search;
      if (mode === current.mode) return;
      apply({ ...current, mode, max: PRICE_RANGE[mode].default });
    },
    [apply],
  );

  return { applied, setApplied, apply, switchMode };
}
