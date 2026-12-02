import { describe, expect, it } from "vitest";

import { collectSearches, fetchListings, type ListedItem } from "./pipeline";
import type { ListingResult, SearchDef, SearchItem, Source } from "./sources/types";

const NOW = new Date("2026-12-03T00:00:00.000Z");

type Pages = Record<string, Array<Array<string> | Error>>;

/** A source whose search pages and listings are plain data; ids double as slugs. */
function fakeSource(
  pages: Pages,
  listing: (item: SearchItem, searches: readonly string[]) => ListingResult | Error = (
    item,
    searches,
  ) => ({
    status: "ok",
    row: {
      id: item.id,
      slug: item.slug,
      name: item.id,
      dailyType: "AMOUNT",
      monthlyType: "AMOUNT",
      detailFetchedAt: NOW,
      sourceSearches: [...searches],
    },
    noLocation: false,
    fromCache: false,
  }),
  detailKey: (item: SearchItem) => string = (item) => item.slug,
): Source & { searchCalls: string[] } {
  const searchCalls: string[] = [];
  return {
    name: "renthub",
    searches: Object.keys(pages).map((key) => ({ key, label: key })),
    stats: { networkRequests: 0, cacheHits: 0, buildIdRefreshes: 0, htmlFallbacks: 0 },
    searchCalls,
    async fetchSearchPage(search: SearchDef, page: number) {
      searchCalls.push(`${search.key}:${page}`);
      const all = pages[search.key] ?? [];
      const result = all[page - 1];
      if (result instanceof Error) throw result;
      return {
        items: (result ?? []).map((id) => ({ id, slug: id.replace(/#.*/, ""), updatedAt: null })),
        totalPages: all.length,
        totalCount: all.length * 2,
        fromCache: false,
      };
    },
    detailKey,
    async fetchListing(item, { searches }) {
      const result = listing(item, searches);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

const step = { concurrency: 2, shouldStop: () => false, log: () => {} };
const ids = (listed: readonly ListedItem[]) => listed.map((l) => l.item.id);

describe("collectSearches", () => {
  it("merges items across pages and searches in the site's order", async () => {
    const source = fakeSource({
      daily: [["a", "b"], ["c"], ["d"]],
      monthly: [["c", "e"]],
    });
    const result = await collectSearches(source, source.searches, step);
    expect(ids(result.listed)).toEqual(["a", "b", "c", "d", "e"]);
    expect(result.listed.find((l) => l.item.id === "c")?.searches).toEqual(["daily", "monthly"]);
    expect(result.pages).toBe(4);
    expect(result.completeSearches).toEqual(["daily", "monthly"]);
    expect(result.failedSearches).toEqual([]);
  });

  it("throws on a failing page unless errors are tolerated", async () => {
    const pages: Pages = { daily: [["a"], new Error("boom")], monthly: [["b"]] };
    await expect(
      collectSearches(fakeSource(pages), fakeSource(pages).searches, step),
    ).rejects.toThrow("boom");

    const source = fakeSource(pages);
    const result = await collectSearches(source, source.searches, {
      ...step,
      tolerateErrors: true,
    });
    expect(result.failedSearches).toEqual([{ key: "daily", error: "boom" }]);
    expect(result.completeSearches).toEqual(["monthly"]);
    // Items of the pages that loaded still count as seen.
    expect(ids(result.listed)).toEqual(["a", "b"]);
  });

  it("stops picking pages when asked to", async () => {
    const source = fakeSource({ daily: [["a"], ["b"], ["c"]] });
    let calls = 0;
    const result = await collectSearches(source, source.searches, {
      ...step,
      concurrency: 1,
      shouldStop: () => ++calls > 2,
    });
    expect(result.interrupted).toBe(true);
    expect(result.completeSearches).toEqual([]);
  });
});

const listed = (id: string, searches = ["daily"]): ListedItem => ({
  item: { id, slug: id.replace(/#.*/, ""), updatedAt: null },
  searches,
});

describe("fetchListings", () => {
  it("fetches each detail key once and honours the limit", async () => {
    const lines: string[] = [];
    const source = fakeSource({});
    const result = await fetchListings(source, [listed("a"), listed("a#2"), listed("b")], {
      ...step,
      log: (line) => lines.push(line),
      now: NOW,
    });
    expect(result.rows.map((r) => r.id).toSorted()).toEqual(["a", "b"]);
    expect(lines.join("\n")).toContain("WARN ids a and a#2 share a; fetching it once");

    const limited = await fetchListings(source, [listed("a"), listed("b"), listed("c")], {
      ...step,
      now: NOW,
      limit: 2,
    });
    expect(limited.rows).toHaveLength(2);
  });

  it("sorts results into rows, gone, invalid, failed and no-location", async () => {
    const source = fakeSource({}, (item, searches) => {
      if (item.id === "gone") return { status: "gone", reason: "/en" };
      if (item.id === "bad")
        return { status: "invalid", error: "listing.price: missing", fromCache: true };
      if (item.id === "net") return new Error("HTTP 503");
      return {
        status: "ok",
        row: {
          id: item.id,
          slug: item.slug,
          name: item.id,
          dailyType: "AMOUNT",
          monthlyType: "AMOUNT",
          detailFetchedAt: NOW,
          sourceSearches: [...searches],
        },
        noLocation: item.id === "noloc",
        fromCache: false,
      };
    });
    const entries = [
      "ok",
      "gone",
      "bad",
      "net",
      "noloc",
      ...Array.from({ length: 8 }, (_, i) => `x${i}`),
    ];
    const result = await fetchListings(
      source,
      entries.map((id) => listed(id)),
      { ...step, now: NOW },
    );
    expect(result.rows).toHaveLength(10);
    expect(ids(result.gone)).toEqual(["gone"]);
    expect(result.invalid.map((x) => x.listed.item.id)).toEqual(["bad"]);
    expect(result.failed).toEqual([{ listed: listed("net"), error: "HTTP 503" }]);
    expect(ids(result.noLocation)).toEqual(["noloc"]);
    expect(result.fetched).toBe(11);
    expect(result.fromCache).toBe(1);
  });

  it("keeps one row when two detail pages resolve to the same listing", async () => {
    const source = fakeSource(
      {},
      (item, searches) => ({
        status: "ok",
        row: {
          id: "same",
          slug: item.slug,
          name: "x",
          dailyType: "AMOUNT",
          monthlyType: "AMOUNT",
          detailFetchedAt: NOW,
          sourceSearches: [...searches],
        },
        noLocation: false,
        fromCache: false,
      }),
      (item) => item.id,
    );
    const result = await fetchListings(source, [listed("p", ["daily"]), listed("q", ["monthly"])], {
      ...step,
      concurrency: 1,
      now: NOW,
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.sourceSearches).toEqual(["daily", "monthly"]);
  });

  it("aborts when more than 10% of the fetched details are invalid", async () => {
    const invalidFor = (bad: Set<string>) =>
      fakeSource({}, (item) =>
        bad.has(item.id)
          ? { status: "invalid", error: "x", fromCache: false }
          : {
              status: "ok",
              row: {
                id: item.id,
                slug: item.slug,
                name: item.id,
                dailyType: "AMOUNT",
                monthlyType: "AMOUNT",
                detailFetchedAt: NOW,
              },
              noLocation: false,
              fromCache: false,
            },
      );
    const ten = Array.from({ length: 10 }, (_, i) => listed(`l${i}`));
    await expect(
      fetchListings(invalidFor(new Set(["l1", "l2"])), ten, { ...step, now: NOW }),
    ).rejects.toThrow(/2\/10 listings failed validation/);
    const ok = await fetchListings(invalidFor(new Set(["l3"])), ten, { ...step, now: NOW });
    expect(ok.rows).toHaveLength(9);
  });
});
