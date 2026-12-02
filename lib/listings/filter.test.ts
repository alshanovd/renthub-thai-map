import { describe, expect, it } from "vitest";

import {
  applySearch,
  DEFAULT_SEARCH,
  hasLocation,
  inBounds,
  matchesSearch,
  oneListingPerGroup,
  pinFromCard,
  type Search,
} from "./filter";
import type { ListingSummary, PriceRange } from "./types";

const amount = (min: number | null, max: number | null = min): PriceRange => ({
  type: "AMOUNT",
  min,
  max,
});
const call: PriceRange = { type: "CALL", min: null, max: null };
const none: PriceRange = { type: "NO_DAILY_RENTAL", min: null, max: null };
const noShort: PriceRange = { type: "NONE", min: null, max: null };

function listing(id: string, overrides: Partial<ListingSummary> = {}): ListingSummary {
  return {
    id,
    source: "renthub",
    propertyType: "APARTMENT",
    slug: `slug-${id}`,
    name: `Listing ${id}`,
    district: null,
    subdistrict: null,
    lat: 18.79,
    lng: 98.98,
    daily: none,
    monthly: { type: "NO_MONTHLY_RENTAL", min: null, max: null },
    short: noShort,
    shortTerms: {},
    cover: null,
    pictures: [],
    roomCount: 1,
    refreshedAt: null,
    deleted: false,
    groupId: null,
    groupPrices: null,
    alternates: [],
    contacts: {},
    ...overrides,
  };
}

const ids = (list: ListingSummary[]) => list.map((item) => item.id);

describe("applySearch", () => {
  const listings = [
    listing("a", { daily: amount(500, 700), monthly: amount(9000) }),
    listing("b", { daily: amount(800), monthly: call }),
    listing("c", { daily: amount(801), monthly: amount(15_000, 20_000) }),
    listing("d", { daily: call, monthly: amount(16_000) }),
    listing("e", { daily: none, monthly: amount(3000) }),
    listing("f", { daily: amount(null, 300) }),
    listing("g", { daily: amount(null, null) }),
    listing("h", { daily: amount(100) }),
  ];

  it("filters day mode by daily min ≤ max, AMOUNT only", () => {
    expect(ids(applySearch(listings, DEFAULT_SEARCH))).toEqual(["h", "f", "a", "b"]);
  });

  it("includes daily CALL listings last when the switch is on", () => {
    expect(ids(applySearch(listings, { ...DEFAULT_SEARCH, call: true }))).toEqual([
      "h",
      "f",
      "a",
      "b",
      "d",
    ]);
  });

  it("sorts price descending with CALL still last", () => {
    const search: Search = { ...DEFAULT_SEARCH, call: true, sort: "price-desc" };
    expect(ids(applySearch(listings, search))).toEqual(["b", "a", "f", "h", "d"]);
  });

  it("filters month mode by the monthly price", () => {
    const search: Search = {
      ...DEFAULT_SEARCH,
      mode: "month",
      max: 15_000,
      call: false,
      sort: "price-asc",
    };
    expect(ids(applySearch(listings, search))).toEqual(["e", "a", "c"]);
    expect(ids(applySearch(listings, { ...search, call: true }))).toEqual(["e", "a", "c", "b"]);
  });

  it("month mode ignores daily CALL and only adds monthly CALL when the switch is on", () => {
    const search: Search = {
      ...DEFAULT_SEARCH,
      mode: "month",
      max: 16_000,
      call: false,
      sort: "price-desc",
    };
    // d is daily CALL but monthly ฿16,000: matched by its monthly price only.
    expect(ids(applySearch(listings, search))).toEqual(["d", "c", "a", "e"]);
    expect(ids(applySearch(listings, { ...search, call: true }))).toEqual([
      "d",
      "c",
      "a",
      "e",
      "b",
    ]);
  });

  it("treats max = Infinity as no upper limit", () => {
    const day: Search = { ...DEFAULT_SEARCH, max: Number.POSITIVE_INFINITY };
    expect(ids(applySearch(listings, day))).toEqual(["h", "f", "a", "b", "c"]);
    const month: Search = { ...day, mode: "month", call: true };
    expect(ids(applySearch(listings, month))).toEqual(["e", "a", "c", "d", "b"]);
  });

  it("matchesSearch agrees with applySearch", () => {
    const search: Search = {
      ...DEFAULT_SEARCH,
      mode: "month",
      max: 9000,
      call: true,
      sort: "updated",
    };
    const expected = ids(applySearch(listings, search)).toSorted();
    expect(ids(listings.filter((item) => matchesSearch(item, search)))).toEqual(expected);
  });

  it("breaks price ties by id", () => {
    const tied = [listing("z", { daily: amount(500) }), listing("y", { daily: amount(500) })];
    expect(ids(applySearch(tied, DEFAULT_SEARCH))).toEqual(["y", "z"]);
  });

  it("sorts by refreshedAt newest first, nulls last", () => {
    const list = [
      listing("old", { daily: amount(100), refreshedAt: "2026-01-01T00:00:00Z" }),
      listing("never", { daily: amount(100) }),
      listing("new", { daily: amount(100), refreshedAt: "2026-10-01T00:00:00Z" }),
    ];
    expect(ids(applySearch(list, { ...DEFAULT_SEARCH, sort: "updated" }))).toEqual([
      "new",
      "old",
      "never",
    ]);
  });

  it("does not mutate the input", () => {
    const input = [listing("b", { daily: amount(200) }), listing("a", { daily: amount(100) })];
    applySearch(input, DEFAULT_SEARCH);
    expect(ids(input)).toEqual(["b", "a"]);
  });
});

describe("short mode", () => {
  const list = [
    listing("s1", { short: amount(4000, 4500), monthly: amount(5000) }),
    listing("s2", { short: amount(null, 9000) }),
    listing("s3", { short: call }),
    listing("s4", { monthly: amount(3000) }), // no short contract
  ];
  const short: Search = { ...DEFAULT_SEARCH, mode: "short", max: 15_000 };

  it("filters and sorts by the short-contract price; NONE never matches", () => {
    expect(ids(applySearch(list, short))).toEqual(["s1", "s2"]);
    expect(ids(applySearch(list, { ...short, call: true }))).toEqual(["s1", "s2", "s3"]);
    expect(ids(applySearch(list, { ...short, max: 5000 }))).toEqual(["s1"]);
    expect(ids(applySearch(list, { ...short, max: Number.POSITIVE_INFINITY }))).toEqual([
      "s1",
      "s2",
    ]);
  });

  it("prices pins by the short contract", () => {
    expect(pinFromCard(list[0], "short")).toMatchObject({ price: 4000, kind: "amount" });
    expect(pinFromCard(list[2], "short")).toMatchObject({ price: null, kind: "call" });
    expect(pinFromCard(list[3], "short")).toMatchObject({ price: null, kind: "amount" });
  });
});

describe("type and source filters", () => {
  const list = [
    listing("apt", { daily: amount(500) }),
    listing("old", { daily: amount(500), propertyType: null }), // before the backfill
    listing("hotel", { daily: amount(500), propertyType: "HOTEL" }),
    listing("ph-1", { daily: amount(500), source: "propertyhub", propertyType: "CONDO" }),
    listing("ph-2", { daily: amount(500), source: "propertyhub", propertyType: "HOME" }),
  ];

  it("shows everything when all types and sources are selected", () => {
    expect(ids(applySearch(list, DEFAULT_SEARCH))).toEqual(["apt", "hotel", "old", "ph-1", "ph-2"]);
  });

  it("treats a null property type as an apartment", () => {
    expect(ids(applySearch(list, { ...DEFAULT_SEARCH, types: ["apartment"] }))).toEqual([
      "apt",
      "old",
    ]);
    expect(ids(applySearch(list, { ...DEFAULT_SEARCH, types: ["hotel"] }))).toEqual(["hotel"]);
  });

  it("maps house to HOME and filters by source", () => {
    expect(ids(applySearch(list, { ...DEFAULT_SEARCH, types: ["condo", "house"] }))).toEqual([
      "ph-1",
      "ph-2",
    ]);
    expect(ids(applySearch(list, { ...DEFAULT_SEARCH, sources: ["renthub"] }))).toEqual([
      "apt",
      "hotel",
      "old",
    ]);
    expect(
      ids(applySearch(list, { ...DEFAULT_SEARCH, types: ["house"], sources: ["renthub"] })),
    ).toEqual([]);
  });

  it("matchesSearch checks type and source too", () => {
    expect(matchesSearch(list[3], { ...DEFAULT_SEARCH, sources: ["propertyhub"] })).toBe(true);
    expect(matchesSearch(list[3], { ...DEFAULT_SEARCH, sources: ["renthub"] })).toBe(false);
    expect(matchesSearch(list[1], { ...DEFAULT_SEARCH, types: ["apartment"] })).toBe(true);
    expect(matchesSearch(list[1], { ...DEFAULT_SEARCH, types: ["condo"] })).toBe(false);
  });
});

describe("duplicate groups", () => {
  // "200" (renthub) is canonical; "ph-9" (propertyhub) is its duplicate; "100" is standalone.
  const canonical = listing("200", { daily: amount(700), groupId: "200" });
  const duplicate = listing("ph-9", {
    daily: amount(400),
    source: "propertyhub",
    propertyType: "CONDO",
    groupId: "200",
  });
  const standalone = listing("100", { daily: amount(600) });
  const list = [duplicate, standalone, canonical];

  it("keeps one listing per group: the canonical member when it matches", () => {
    expect(ids(applySearch(list, DEFAULT_SEARCH))).toEqual(["100", "200"]);
  });

  it("falls back to a matching member when the canonical one is filtered out", () => {
    expect(ids(applySearch(list, { ...DEFAULT_SEARCH, max: 500 }))).toEqual(["ph-9"]);
    expect(ids(applySearch(list, { ...DEFAULT_SEARCH, sources: ["propertyhub"] }))).toEqual([
      "ph-9",
    ]);
    expect(ids(applySearch(list, { ...DEFAULT_SEARCH, types: ["condo"] }))).toEqual(["ph-9"]);
    expect(ids(applySearch(list, { ...DEFAULT_SEARCH, sources: ["renthub"] }))).toEqual([
      "100",
      "200",
    ]);
  });

  it("picks the smallest id when no canonical member is present", () => {
    const a = listing("b-2", { groupId: "x" });
    const b = listing("b-1", { groupId: "x" });
    expect(ids(oneListingPerGroup([a, b]))).toEqual(["b-1"]);
    expect(ids(oneListingPerGroup([b, a, listing("x", { groupId: "x" })]))).toEqual(["x"]);
  });
});

describe("inBounds", () => {
  const bounds = { north: 19, south: 18, east: 99, west: 98 };

  it("accepts points inside, including the edges", () => {
    expect(inBounds({ lat: 18.5, lng: 98.5 }, bounds)).toBe(true);
    expect(inBounds({ lat: 19, lng: 98 }, bounds)).toBe(true);
  });

  it("rejects points outside and missing coordinates", () => {
    expect(inBounds({ lat: 19.1, lng: 98.5 }, bounds)).toBe(false);
    expect(inBounds({ lat: 18.5, lng: 99.1 }, bounds)).toBe(false);
    expect(inBounds({ lat: null, lng: 98.5 }, bounds)).toBe(false);
    expect(inBounds({ lat: 18.5, lng: null }, bounds)).toBe(false);
  });

  it("handles bounds crossing the antimeridian", () => {
    const wrap = { north: 10, south: -10, east: -170, west: 170 };
    expect(inBounds({ lat: 0, lng: 175 }, wrap)).toBe(true);
    expect(inBounds({ lat: 0, lng: -175 }, wrap)).toBe(true);
    expect(inBounds({ lat: 0, lng: 0 }, wrap)).toBe(false);
  });
});

describe("hasLocation", () => {
  it("requires both coordinates", () => {
    expect(hasLocation(listing("a"))).toBe(true);
    expect(hasLocation(listing("b", { lat: null }))).toBe(false);
  });
});
