/**
 * The shared favorites list (one for every visitor), stored in the DB behind `/api/favorites`.
 * Read with TanStack Query; toggles update the cache optimistically and roll back on error.
 * Favorites saved in this browser's localStorage by older versions are uploaded once.
 */
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";

import type { FavoritesResponse } from "@/lib/listings/types";

/** localStorage key of the pre-DB favorites (`{ id, addedAt }[]`); migrated, then removed. */
export const FAVORITES_KEY = "renthub-map:favorites:v1";

export const FAVORITES_QUERY_KEY = ["favorites"] as const;
const FAVORITES_MUTATION_KEY = ["favorites", "mutation"] as const;

export type FavoritesData = FavoritesResponse;

export const EMPTY_FAVORITES: FavoritesData = Object.freeze({
  ids: Object.freeze([]) as unknown as string[],
  members: Object.freeze({}) as Record<string, string[]>,
});

// ---------------------------------------------------------------------------------------------
// Pure helpers (tested)

/** Ids that show a heart: the favorites and the other members of their duplicate groups. */
export function favoriteIdSet(data: FavoritesData): Set<string> {
  const set = new Set(data.ids);
  for (const id of data.ids) for (const member of data.members[id] ?? []) set.add(member);
  return set;
}

/**
 * The Favorites tab's ids: newest first, one per duplicate group (a favorite whose group already
 * has a newer favorite is left out).
 */
export function favoriteListIds(data: FavoritesData): string[] {
  const covered = new Set<string>();
  const list: string[] = [];
  for (const id of data.ids.toReversed()) {
    if (covered.has(id)) continue;
    covered.add(id);
    for (const member of data.members[id] ?? []) covered.add(member);
    list.push(id);
  }
  return list;
}

/** The favorite ids among a listing's group members (what un-hearting it removes). */
export function favoritesAmong(data: FavoritesData, memberIds: readonly string[]): string[] {
  return data.ids.filter((id) => memberIds.includes(id));
}

/** Optimistic state after adding `id`, whose group's other members are `others`. */
export function withFavorite(
  data: FavoritesData,
  id: string,
  others: readonly string[],
): FavoritesData {
  if (data.ids.includes(id)) return data;
  const members = { ...data.members };
  if (others.length > 0) members[id] = [...others];
  return { ids: [...data.ids, id], members };
}

/** Optimistic state after removing `ids`. */
export function withoutFavorites(data: FavoritesData, ids: readonly string[]): FavoritesData {
  const members = { ...data.members };
  for (const id of ids) delete members[id];
  return { ids: data.ids.filter((id) => !ids.includes(id)), members };
}

/**
 * Ids of the old localStorage favorites (`{ id, addedAt }[]`), oldest first; anything malformed
 * is skipped, invalid JSON gives `[]`.
 */
export function parseLegacyFavorites(raw: string | null): string[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const entries = new Map<string, number>();
  for (const value of data as unknown[]) {
    if (typeof value !== "object" || value === null) continue;
    const { id, addedAt } = value as { id?: unknown; addedAt?: unknown };
    if (typeof id !== "string" || id.length === 0 || entries.has(id)) continue;
    entries.set(id, typeof addedAt === "number" && Number.isFinite(addedAt) ? addedAt : 0);
  }
  return [...entries].toSorted((a, b) => a[1] - b[1]).map(([id]) => id);
}

// ---------------------------------------------------------------------------------------------
// API client

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** A non-2xx `/api/favorites` response. */
export class FavoritesError extends Error {
  override name = "FavoritesError";
  constructor(readonly status: number) {
    super(`/api/favorites → ${String(status)}`);
  }
}

export type FavoritesApi = {
  list: (signal?: AbortSignal) => Promise<FavoritesData>;
  add: (id: string) => Promise<FavoritesData>;
  remove: (id: string) => Promise<FavoritesData>;
};

export function createFavoritesApi(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): FavoritesApi {
  const call = async (url: string, init?: RequestInit): Promise<FavoritesData> => {
    const response = await fetchImpl(url, { cache: "no-store", ...init });
    if (!response.ok) throw new FavoritesError(response.status);
    const body = (await response.json()) as Partial<FavoritesData>;
    return { ids: body.ids ?? [], members: body.members ?? {} };
  };
  return {
    list: (signal) => call("/api/favorites", { signal }),
    add: (id) =>
      call("/api/favorites", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id }),
      }),
    remove: (id) => call(`/api/favorites?id=${encodeURIComponent(id)}`, { method: "DELETE" }),
  };
}

export const favoritesApi = createFavoritesApi();

/** The subset of `Storage` the migration needs (injectable for tests). */
export type KeyValueStorage = Pick<Storage, "getItem" | "removeItem">;

function defaultStorage(): KeyValueStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * One-time migration of the old localStorage favorites: adds the ones the server lacks (oldest
 * first, so their order survives), then removes the local key. Returns the server's final
 * state, or null when there was nothing to do. If an upload fails the key is kept (retried on
 * the next page load) and the error is thrown. Every storage access is wrapped in try/catch.
 */
export async function migrateLegacyFavorites(
  serverIds: readonly string[],
  add: (id: string) => Promise<FavoritesData>,
  storage: KeyValueStorage | null = defaultStorage(),
): Promise<FavoritesData | null> {
  let raw: string | null = null;
  try {
    raw = storage?.getItem(FAVORITES_KEY) ?? null;
  } catch {
    return null;
  }
  if (raw === null) return null;
  let latest: FavoritesData | null = null;
  for (const id of parseLegacyFavorites(raw)) {
    if (!serverIds.includes(id)) latest = await add(id);
  }
  try {
    storage?.removeItem(FAVORITES_KEY);
  } catch {
    // Storage blocked: the next load tries again, and finds nothing missing.
  }
  return latest;
}

// ---------------------------------------------------------------------------------------------
// React

/** Runs the localStorage migration at most once per page load (several components read favorites). */
let migrationStarted = false;

export type ToggleVariables =
  | { kind: "add"; id: string; others: string[] }
  | { kind: "remove"; ids: string[] };

export type Favorites = {
  /** The Favorites tab's ids: newest added first, one per duplicate group. */
  ids: readonly string[];
  /** Ids showing a heart (favorites plus the other members of their groups). */
  idSet: ReadonlySet<string>;
  isFavorite: (id: string) => boolean;
  /**
   * Toggles a listing. `memberIds`: every member of its group, itself included (default: just
   * the id). A heart on any member counts for the group, so removing un-hearts all of them.
   */
  toggle: (id: string, memberIds?: readonly string[]) => void;
};

/**
 * The shared favorites. SSR-safe: no favorites on the server and until the first response.
 * Toggles are optimistic (rolled back on error); the server's reply becomes the new state once
 * no other toggle is in flight.
 */
export function useFavorites(api: FavoritesApi = favoritesApi): Favorites {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: FAVORITES_QUERY_KEY,
    queryFn: ({ signal }) => api.list(signal),
    staleTime: 30_000,
    gcTime: Number.POSITIVE_INFINITY,
  });
  const data = query.data ?? EMPTY_FAVORITES;

  const serverIds = query.isSuccess ? query.data.ids : null;
  useEffect(() => {
    if (serverIds === null || migrationStarted) return;
    migrationStarted = true;
    migrateLegacyFavorites(serverIds, api.add)
      .then((next) => {
        if (next) queryClient.setQueryData(FAVORITES_QUERY_KEY, next);
      })
      .catch(() => {
        migrationStarted = false;
      });
  }, [serverIds, api, queryClient]);

  const { mutate } = useMutation(toggleMutationOptions(queryClient, api));

  const ids = useMemo(() => favoriteListIds(data), [data]);
  const idSet = useMemo(() => favoriteIdSet(data), [data]);
  const isFavorite = useCallback((id: string) => idSet.has(id), [idSet]);
  const toggle = useCallback(
    (id: string, memberIds: readonly string[] = [id]) => {
      const current = queryClient.getQueryData<FavoritesData>(FAVORITES_QUERY_KEY) ?? data;
      mutate(toggleVariables(current, id, memberIds));
    },
    [queryClient, data, mutate],
  );

  return { ids, idSet, isFavorite, toggle };
}

/**
 * What toggling `id` does: remove every favorite among its group members (`memberIds`, itself
 * included) if there is one, otherwise add `id`.
 */
export function toggleVariables(
  data: FavoritesData,
  id: string,
  memberIds: readonly string[] = [id],
): ToggleVariables {
  const members = memberIds.includes(id) ? memberIds : [id, ...memberIds];
  const existing = favoritesAmong(data, members);
  if (existing.length > 0) return { kind: "remove", ids: existing };
  return { kind: "add", id, others: members.filter((member) => member !== id) };
}

/**
 * The toggle mutation: an optimistic cache update, rolled back on error; once the last toggle in
 * flight settles, the server's reply (or a refetch after an error) replaces the cache.
 */
export function toggleMutationOptions(queryClient: QueryClient, api: FavoritesApi) {
  return {
    mutationKey: FAVORITES_MUTATION_KEY,
    mutationFn: async (variables: ToggleVariables): Promise<FavoritesData | null> => {
      if (variables.kind === "add") return api.add(variables.id);
      let latest: FavoritesData | null = null;
      for (const id of variables.ids) latest = await api.remove(id);
      return latest;
    },
    onMutate: async (variables: ToggleVariables) => {
      await queryClient.cancelQueries({ queryKey: FAVORITES_QUERY_KEY });
      const previous = queryClient.getQueryData<FavoritesData>(FAVORITES_QUERY_KEY);
      const base = previous ?? EMPTY_FAVORITES;
      queryClient.setQueryData<FavoritesData>(
        FAVORITES_QUERY_KEY,
        variables.kind === "add"
          ? withFavorite(base, variables.id, variables.others)
          : withoutFavorites(base, variables.ids),
      );
      return { previous };
    },
    onError: (
      _error: unknown,
      _variables: ToggleVariables,
      context: { previous: FavoritesData | undefined } | undefined,
    ) => {
      queryClient.setQueryData(FAVORITES_QUERY_KEY, context?.previous ?? EMPTY_FAVORITES);
    },
    onSettled: (result: FavoritesData | null | undefined) => {
      // Only the last toggle in flight may replace the optimistic state with the server's.
      if (queryClient.isMutating({ mutationKey: FAVORITES_MUTATION_KEY }) > 1) return;
      if (result) queryClient.setQueryData(FAVORITES_QUERY_KEY, result);
      else void queryClient.invalidateQueries({ queryKey: FAVORITES_QUERY_KEY });
    },
  };
}
