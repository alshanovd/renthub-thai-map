import { readFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createLimiter } from "../../http";
import { createRenthubSource } from "./index";
import { RENTHUB_SEARCHES } from "./searches";

const fixture = async (name: string) =>
  JSON.parse(
    await readFile(path.join(import.meta.dirname, "../../__fixtures__/renthub", name), "utf8"),
  ) as { pageProps: Record<string, unknown> };

const homeHtml = `<script id="__NEXT_DATA__" type="application/json">{"buildId":"renthub-web-test"}</script>`;
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

function stubFetch(route: (url: string) => Response | Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      return url.endsWith("/en") ? new Response(homeHtml) : route(url);
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const source = () =>
  createRenthubSource({
    cache: null,
    maxAgeMs: 0,
    offline: false,
    limiter: createLimiter({ minGapMs: 0, maxGapMs: 0 }),
    sleep: async () => {},
    log: () => {},
  });

const NOW = new Date("2026-12-03T00:00:00.000Z");
const SHORT = RENTHUB_SEARCHES[2];

describe("renthub source", () => {
  it("lists search items with the hotel flag and updatedAt", async () => {
    const page = await fixture("search-page-short.json");
    stubFetch(() => json(page));
    const result = await source().fetchSearchPage(SHORT, 1);
    expect(result).toMatchObject({ totalPages: 2, totalCount: 60, fromCache: false });
    expect(result.items.map((i) => [i.id, i.isHotel])).toEqual([
      ["68193", true],
      ["25035", false],
    ]);
    expect(result.items[0]?.updatedAt).toBeInstanceOf(Date);
  });

  it("maps a listing, taking the hotel flag from the search item", async () => {
    const detail = await fixture("listing-detail-short.json");
    stubFetch(() => json(detail));
    const item = { id: "68193", slug: "rimnahome-181", updatedAt: null, isHotel: true };
    const result = await source().fetchListing(item, { searches: ["short"], now: NOW });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.row).toMatchObject({
      id: "68193",
      source: "renthub",
      propertyType: "HOTEL",
      shortType: "AMOUNT",
      sourceSearches: ["short"],
      firstSeenAt: NOW,
    });
    expect(result.noLocation).toBe(false);
  });

  it("reports gone and invalid listings", async () => {
    const item = { id: "1", slug: "x", updatedAt: null, isHotel: null };
    stubFetch(() => json({ pageProps: { __N_REDIRECT: "/en", __N_REDIRECT_STATUS: 308 } }));
    expect(await source().fetchListing(item, { searches: ["daily"], now: NOW })).toEqual({
      status: "gone",
      reason: "/en",
    });

    stubFetch(() => json({ pageProps: { listing: { id: "1" } } }));
    const invalid = await source().fetchListing(item, { searches: ["daily"], now: NOW });
    expect(invalid).toMatchObject({ status: "invalid", fromCache: false });
  });

  it("uses the slug as the detail key", () => {
    expect(source().detailKey({ id: "1", slug: "a", updatedAt: null, isHotel: null })).toBe("a");
  });
});
