import { readFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createLimiter } from "../../http";
import { EmptyResultError } from "../../shared/next-site";
import { assertSearchPage, detailGoneReason, readSearchPage } from "./client";
import { createPropertyhubSource, OUTSIDE_CHIANG_MAI } from "./index";
import { PROPERTYHUB_SEARCHES, searchPagePath } from "./searches";

type Payload = { pageProps: Record<string, unknown> };
const fixture = async (name: string) =>
  JSON.parse(
    await readFile(path.join(import.meta.dirname, "../../__fixtures__/propertyhub", name), "utf8"),
  ) as Payload;

const BUILD_ID = "propertyhub-web-test";
const homeHtml = `<script id="__NEXT_DATA__" type="application/json">{"buildId":"${BUILD_ID}"}</script>`;
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

function stubFetch(route: (url: string) => Response | Promise<Response>) {
  const fetch = vi.fn(async (input: string | URL) => {
    const url = String(input);
    return url.endsWith("/en") ? new Response(homeHtml) : route(url);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const source = () =>
  createPropertyhubSource({
    cache: null,
    maxAgeMs: 0,
    offline: false,
    limiter: createLimiter({ minGapMs: 0, maxGapMs: 0 }),
    sleep: async () => {},
    log: () => {},
  });

const NOW = new Date("2026-12-03T00:00:00.000Z");
const [CONDO, HOME, BUSINESS] = PROPERTYHUB_SEARCHES;
const item = { id: "ph-6073433", rawId: "6073433", slug: "condo", updatedAt: null };

describe("propertyhub searches", () => {
  it("pages by path, page 1 without a suffix", () => {
    expect(searchPagePath(CONDO, 1)).toBe("condo-for-rent/chiang-mai");
    expect(searchPagePath(HOME, 3)).toBe("home-for-rent/chiang-mai/3");
    expect(BUSINESS.key).toBe("ph-business");
  });
});

describe("propertyhub source", () => {
  it("lists search items with prefixed ids and contacts from the data route", async () => {
    const page = await fixture("search-page.json");
    const fetch = stubFetch(() => json(page));
    const result = await source().fetchSearchPage(CONDO, 2);
    expect(fetch).toHaveBeenLastCalledWith(
      `https://propertyhub.in.th/_next/data/${BUILD_ID}/en/condo-for-rent/chiang-mai/2.json`,
      expect.anything(),
    );
    expect(result).toMatchObject({ totalPages: 12, totalCount: 676, fromCache: false });
    expect(result.items.map((i) => [i.id, i.rawId])).toEqual([
      ["ph-6091787", "6091787"],
      ["ph-5571864", "5571864"],
    ]);
    expect(result.items[0]?.updatedAt).toBeInstanceOf(Date);
    expect(result.items[0]?.contacts).toEqual({
      name: "Test Owner",
      phones: ["0812345678"],
      lineId: "test-line-id",
      isAgency: false,
    });
    expect(JSON.stringify(result.items)).not.toContain("999999");
  });

  it("rejects a page that is not the requested one", async () => {
    const page = await fixture("search-page.json");
    stubFetch(() => json(page));
    // The data route answers page 2; the HTML fallback too (same body), so both fail.
    await expect(source().fetchSearchPage(CONDO, 3)).rejects.toThrow(
      /asked for page 3, got page 2/,
    );
  });

  it("maps a listing detail from the data route", async () => {
    const detail = await fixture("listing-condo.json");
    const fetch = stubFetch(() => json(detail));
    const result = await source().fetchListing(
      { ...item, slug: "2-br-condo-at-escent-ville-chiangmai-in-fa-ham-id-2926543" },
      { searches: ["ph-condo"], now: NOW },
    );
    expect(fetch).toHaveBeenLastCalledWith(
      `https://propertyhub.in.th/_next/data/${BUILD_ID}/en/listings/2-br-condo-at-escent-ville-chiangmai-in-fa-ham-id-2926543---6073433.json`,
      expect.anything(),
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.row).toMatchObject({ id: "ph-6073433", source: "propertyhub" });
    expect(result.row.contacts?.phones).toEqual(["081-234-5678"]);
  });

  it("reports a listing as gone when propertyhub serves another id", async () => {
    const detail = await fixture("listing-condo.json");
    stubFetch(() => json(detail));
    const result = await source().fetchListing(
      { id: "ph-1", rawId: "1", slug: "x", updatedAt: null },
      { searches: ["ph-condo"], now: NOW },
    );
    expect(result).toEqual({ status: "gone", reason: "got listing 6073433 instead" });
  });

  it("reports offline, outside-province and invalid listings", async () => {
    const detail = await fixture("listing-condo.json");
    const listing = detail.pageProps.listing as Record<string, unknown>;
    const ctx = { searches: ["ph-condo"], now: NOW };

    stubFetch(() => json({ pageProps: { listing: { ...listing, displayStatus: "OFFLINE" } } }));
    expect(await source().fetchListing(item, ctx)).toEqual({
      status: "gone",
      reason: "displayStatus OFFLINE",
    });

    stubFetch(() =>
      json({
        pageProps: { listing: { ...listing, address: "Mueang Lamphun Lamphun", project: null } },
      }),
    );
    expect(await source().fetchListing(item, ctx)).toEqual({
      status: "gone",
      reason: OUTSIDE_CHIANG_MAI,
    });

    stubFetch(() => json({ pageProps: { listing: { id: 6073433 } } }));
    expect(await source().fetchListing(item, ctx)).toMatchObject({
      status: "invalid",
      fromCache: false,
    });
  });

  it("uses the id as the detail key", () => {
    expect(source().detailKey(item)).toBe("ph-6073433");
  });
});

const emptyPage = (page: number, totalPages: number) => ({
  resultListings: [],
  pagination: { page, perPage: 60, totalCount: 10, totalPages },
});

describe("propertyhub client helpers", () => {
  it("reads both search page shapes", async () => {
    const page = await fixture("search-page.json");
    const { resultListings, pagination } = page.pageProps;
    const nested = readSearchPage({ listings: { listings: resultListings, pagination } }, "u");
    expect(nested.listings).toHaveLength(2);
    expect(nested.page).toBe(2);
  });

  it("throws on an empty page that should have listings", () => {
    expect(() => assertSearchPage(1, emptyPage(1, 1), "u")).toThrow(EmptyResultError);
    expect(() => assertSearchPage(2, emptyPage(2, 3), "u")).toThrow(EmptyResultError);
    expect(() => assertSearchPage(4, emptyPage(4, 3), "u")).not.toThrow();
  });

  it("detects gone details", () => {
    expect(detailGoneReason({ listing: { id: 5, displayStatus: "ONLINE" } }, "5")).toBeNull();
    expect(detailGoneReason({ listing: { id: 6 } }, "5")).toBe("got listing 6 instead");
  });
});
