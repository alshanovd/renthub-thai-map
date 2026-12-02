import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import {
  createFavoritesApi,
  EMPTY_FAVORITES,
  FAVORITES_KEY,
  FAVORITES_QUERY_KEY,
  type FavoritesApi,
  type FavoritesData,
  favoriteIdSet,
  favoriteListIds,
  favoritesAmong,
  type KeyValueStorage,
  migrateLegacyFavorites,
  parseLegacyFavorites,
  toggleMutationOptions,
  toggleVariables,
  withFavorite,
  withoutFavorites,
} from "./favorites";

const data = (ids: string[], members: Record<string, string[]> = {}): FavoritesData => ({
  ids,
  members,
});

describe("favorites state helpers", () => {
  // "1" and "ph-1" are the same rental (a duplicate group); "2" is standalone.
  const grouped = data(["1", "2"], { "1": ["ph-1"] });

  it("hearts every member of a favorite's group", () => {
    expect([...favoriteIdSet(grouped)].toSorted()).toEqual(["1", "2", "ph-1"]);
    expect(favoriteIdSet(EMPTY_FAVORITES).size).toBe(0);
  });

  it("lists newest first, one per group", () => {
    expect(favoriteListIds(grouped)).toEqual(["2", "1"]);
    // Both members favorited (e.g. by the old local list): only the newest is listed.
    const both = data(["1", "2", "ph-1"], { "1": ["ph-1"], "ph-1": ["1"] });
    expect(favoriteListIds(both)).toEqual(["ph-1", "2"]);
  });

  it("toggling a member of a favorite group removes the group's favorites", () => {
    expect(toggleVariables(grouped, "ph-1", ["ph-1", "1"])).toEqual({ kind: "remove", ids: ["1"] });
    expect(toggleVariables(grouped, "2")).toEqual({ kind: "remove", ids: ["2"] });
    expect(toggleVariables(grouped, "3", ["3", "ph-3"])).toEqual({
      kind: "add",
      id: "3",
      others: ["ph-3"],
    });
    expect(favoritesAmong(grouped, ["ph-1"])).toEqual([]);
  });

  it("builds optimistic states", () => {
    const added = withFavorite(grouped, "3", ["ph-3"]);
    expect(added).toEqual(data(["1", "2", "3"], { "1": ["ph-1"], "3": ["ph-3"] }));
    expect(withFavorite(grouped, "2", [])).toBe(grouped);
    expect(withoutFavorites(added, ["1", "3"])).toEqual(data(["2"]));
    expect(grouped).toEqual(data(["1", "2"], { "1": ["ph-1"] })); // not mutated
  });
});

describe("parseLegacyFavorites", () => {
  it("returns [] for missing, corrupt or non-array JSON", () => {
    expect(parseLegacyFavorites(null)).toEqual([]);
    expect(parseLegacyFavorites("{not json")).toEqual([]);
    expect(parseLegacyFavorites('{"id":"1"}')).toEqual([]);
  });

  it("drops malformed entries and duplicates, oldest first", () => {
    const raw = JSON.stringify([
      { id: "a", addedAt: 3 },
      { id: "b", addedAt: 1 },
      { id: "a", addedAt: 5 },
      { id: "", addedAt: 2 },
      { id: 7, addedAt: 2 },
      null,
      { id: "c" },
    ]);
    expect(parseLegacyFavorites(raw)).toEqual(["c", "b", "a"]);
  });
});

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: KeyValueStorage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    removeItem: vi.fn((key: string) => {
      values.delete(key);
    }),
  };
  return { storage, values };
}

describe("migrateLegacyFavorites", () => {
  const legacy = JSON.stringify([
    { id: "10", addedAt: 2 },
    { id: "20", addedAt: 1 },
    { id: "30", addedAt: 3 },
  ]);

  it("uploads the missing ones oldest first, then removes the local key", async () => {
    const { storage, values } = memoryStorage({ [FAVORITES_KEY]: legacy });
    const add = vi.fn(async (id: string) => data(["10", id]));
    const result = await migrateLegacyFavorites(["10"], add, storage);
    expect(add.mock.calls.map(([id]) => id)).toEqual(["20", "30"]);
    expect(result).toEqual(data(["10", "30"]));
    expect(values.has(FAVORITES_KEY)).toBe(false);
  });

  it("does nothing without a local list, or when storage is unavailable", async () => {
    const add = vi.fn();
    expect(await migrateLegacyFavorites([], add, memoryStorage().storage)).toBeNull();
    expect(await migrateLegacyFavorites([], add, null)).toBeNull();
    const throwing: KeyValueStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {},
    };
    expect(await migrateLegacyFavorites([], add, throwing)).toBeNull();
    expect(add).not.toHaveBeenCalled();
  });

  it("removes the key without uploads when the server has them all", async () => {
    const { storage, values } = memoryStorage({ [FAVORITES_KEY]: legacy });
    const add = vi.fn();
    expect(await migrateLegacyFavorites(["10", "20", "30"], add, storage)).toBeNull();
    expect(values.has(FAVORITES_KEY)).toBe(false);
  });

  it("keeps the key when an upload fails (retried on the next load)", async () => {
    const { storage, values } = memoryStorage({ [FAVORITES_KEY]: legacy });
    const add = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(migrateLegacyFavorites([], add, storage)).rejects.toThrow("offline");
    expect(values.has(FAVORITES_KEY)).toBe(true);
  });
});

describe("createFavoritesApi", () => {
  it("calls GET, PUT {id} and DELETE ?id= without caching", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ ids: ["1"], members: {} }), { status: 200 }),
    );
    const api = createFavoritesApi(fetchImpl);
    expect(await api.list()).toEqual(data(["1"]));
    await api.add("ph-2");
    await api.remove("ph-2");
    const calls = fetchImpl.mock.calls as unknown as [string, RequestInit][];
    expect(calls.map(([url, init]) => [url, init.method ?? "GET", init.cache])).toEqual([
      ["/api/favorites", "GET", "no-store"],
      ["/api/favorites", "PUT", "no-store"],
      ["/api/favorites?id=ph-2", "DELETE", "no-store"],
    ]);
    expect(calls[1][1].body).toBe('{"id":"ph-2"}');
  });

  it("throws on a non-2xx reply and fills in a missing members map", async () => {
    const failing = createFavoritesApi(async () => new Response("{}", { status: 500 }));
    await expect(failing.list()).rejects.toThrow("500");
    const old = createFavoritesApi(async () => new Response('{"ids":["1"]}'));
    expect(await old.list()).toEqual(data(["1"]));
  });
});

/** A query client holding favorites `["1"]` and a toggle mutation observer over a fake API. */
function setupToggle(api: Partial<FavoritesApi>) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(FAVORITES_QUERY_KEY, data(["1"]));
  const full: FavoritesApi = {
    list: vi.fn(async () => data(["1"])),
    add: vi.fn(async () => data([])),
    remove: vi.fn(async () => data([])),
    ...api,
  };
  const observer = new MutationObserver(queryClient, toggleMutationOptions(queryClient, full));
  const cached = () => queryClient.getQueryData<FavoritesData>(FAVORITES_QUERY_KEY);
  return { queryClient, observer, cached, api: full };
}

describe("toggle mutation", () => {
  const setup = setupToggle;

  it("updates optimistically, then takes the server's reply", async () => {
    const gate = Promise.withResolvers<FavoritesData>();
    const { observer, cached } = setup({ add: vi.fn(() => gate.promise) });
    const pending = observer.mutate({ kind: "add", id: "2", others: ["ph-2"] });
    await vi.waitFor(() => expect(cached()?.ids).toEqual(["1", "2"]));
    expect(cached()?.members).toEqual({ "2": ["ph-2"] });
    gate.resolve(data(["1", "2"], { "2": ["ph-2"], "1": [] }));
    await pending;
    expect(cached()).toEqual(data(["1", "2"], { "2": ["ph-2"], "1": [] }));
  });

  it("rolls back on error", async () => {
    const { observer, cached, api } = setup({
      remove: vi.fn(async () => {
        throw new Error("offline");
      }),
    });
    await expect(observer.mutate({ kind: "remove", ids: ["1"] })).rejects.toThrow("offline");
    expect(api.remove).toHaveBeenCalledWith("1");
    // Rolled back to the previous list, then refetched (the mocked list returns ["1"] too).
    await vi.waitFor(() => expect(cached()).toEqual(data(["1"])));
  });

  it("removes every favorite of a group, one request each", async () => {
    const { observer, cached, api } = setup({ remove: vi.fn(async () => data([])) });
    await observer.mutate({ kind: "remove", ids: ["1", "ph-1"] });
    expect(vi.mocked(api.remove).mock.calls.map(([id]) => id)).toEqual(["1", "ph-1"]);
    expect(cached()).toEqual(data([]));
  });
});
