/**
 * Runs the real API queries (`./api-query`, built from `./api-sql`) on an in-memory Postgres
 * (PGlite) created from the drizzle migrations, and checks them against the in-memory
 * `matchesSearch` / `applySearch` used by the current UI.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import * as schema from "@/lib/db/schema";

import { LISTING_SOURCES, TYPE_KEYS, type TypeKey } from "./facets";
import {
  applySearch,
  DEFAULT_SEARCH,
  hasLocation,
  inBounds,
  matchesSearch,
  modePrice,
  oneListingPerGroup,
  type Search,
} from "./filter";
import { PRICE_MODES } from "./search-range";
import type { ListingSummary, PriceMode } from "./types";

const client = new PGlite();
const db = drizzle(client, { schema });

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: () => {}, cacheTag: () => {} }));
vi.mock("@/lib/db/client", () => ({ getDb: () => db, schema }));

const { getListingCards, getLastScrapeAt, getNoLocationPage, getPins, getSearchTotals } =
  await import("./api-query");

type Price = { type: string; min: number | null; max: number | null };

/** Deterministic pseudo-random generator (mulberry32). */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function fixtureRows(): (typeof schema.listings.$inferInsert)[] {
  const random = rng(42);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
  const dailyPrices = [100, 300, 500, 500, 650, 800, 801, 1200, 2999, 3000, 15_000];
  const monthlyPrices = [2000, 3500, 9000, 15_000, 15_000, 16_000, 60_000];
  const price = (values: number[], none: string): Price => {
    const kind = random();
    if (kind < 0.15) return { type: "CALL", min: null, max: null };
    if (kind < 0.25) return { type: none, min: null, max: null };
    const min = pick(values);
    const variant = random();
    if (variant < 0.1) return { type: "AMOUNT", min: null, max: min }; // max only
    if (variant < 0.15) return { type: "AMOUNT", min: null, max: null }; // no numbers
    return { type: "AMOUNT", min, max: variant < 0.6 ? min : min + 500 };
  };
  const dates = [null, "2026-10-01T00:00:00Z", "2026-10-05T12:00:00Z", "2026-10-10T08:30:00Z"];
  const rows = Array.from({ length: 120 }, (_, i) => {
    const daily = price(dailyPrices, "NO_DAILY_RENTAL");
    const monthly = price(monthlyPrices, "NO_MONTHLY_RENTAL");
    const short = price(monthlyPrices, "NONE");
    const located = random() > 0.15;
    const refreshed = pick(dates);
    const propertyhub = random() < 0.35;
    // Mixed-length ids so byte order differs from numeric order ("100" < "99").
    const base = i % 3 === 0 ? `L-${String(i)}` : String(90 + i * 7);
    const id = propertyhub ? `ph-${base}` : base;
    return {
      id,
      source: propertyhub ? ("propertyhub" as const) : ("renthub" as const),
      // renthub rows scraped before the backfill have no type (null = apartment).
      propertyType: propertyhub
        ? pick(["CONDO", "HOME", "BUSINESS"] as const)
        : pick([null, "APARTMENT", "HOTEL"] as const),
      slug: `slug-${id}`,
      name: `Listing ${id}`,
      lat: located ? 18.7 + random() * 0.2 : null,
      lng: located ? 98.9 + random() * 0.2 : null,
      dailyType: daily.type,
      dailyMin: daily.min,
      dailyMax: daily.max,
      monthlyType: monthly.type,
      monthlyMin: monthly.min,
      monthlyMax: monthly.max,
      shortType: short.type,
      shortMin: short.min,
      shortMax: short.max,
      shortTerms:
        short.type === "AMOUNT" ? { sixMonth: short, oneMonth: { ...short, min: short.max } } : {},
      pictures: [{ path: `/listing_picture/${id}.jpg`, caption: null }],
      renthubRefreshedAt: refreshed === null ? null : new Date(refreshed),
      detailFetchedAt: new Date("2026-10-12T00:00:00Z"),
      deletedAt: random() < 0.1 ? new Date("2026-10-11T00:00:00Z") : null,
      contacts: (i % 4 === 0
        ? { name: `Owner ${id}`, phones: ["0800000000"] }
        : {}) as schema.ListingContacts,
      groupId: null as string | null,
    };
  });
  // Duplicate groups (the first member is canonical): pairs, triples, one whose canonical
  // member is soft-deleted, and one with an active canonical but deleted other members.
  const groups = [
    [0, 1],
    [4, 5, 6],
    [10, 11],
    [15, 16],
    [20, 21, 22],
    [30, 31],
    [40, 41],
    [50, 51, 52],
    [60, 61],
    [70, 71],
  ];
  for (const members of groups) {
    for (const index of members) rows[index].groupId = rows[members[0]].id;
  }
  rows[40].deletedAt = new Date("2026-10-11T00:00:00Z");
  rows[61].deletedAt = new Date("2026-10-11T00:00:00Z");
  rows[60].deletedAt = null;
  // A hand-made 2-member group: the same rental on renthub (canonical) and propertyhub.
  const pair = (id: string, source: "renthub" | "propertyhub", daily: number) => ({
    ...rows[0],
    id,
    source,
    propertyType: source === "renthub" ? ("APARTMENT" as const) : ("CONDO" as const),
    slug: `pair-${id}`,
    name: `Pair ${id}`,
    lat: 18.8,
    lng: 99,
    dailyType: "AMOUNT",
    dailyMin: daily,
    dailyMax: daily,
    deletedAt: null,
    groupId: "9001",
    contacts:
      source === "renthub"
        ? { name: "Owner", phones: ["0800000000"] }
        : { name: "Agent", lineId: "fakeline", isAgency: true },
  });
  rows.push(pair("9001", "renthub", 700), pair("ph-9001", "propertyhub", 400));
  return rows;
}

const rows = fixtureRows();
let all: ListingSummary[] = [];
let active: ListingSummary[] = [];

beforeAll(async () => {
  const dir = join(process.cwd(), "drizzle");
  for (const file of readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .toSorted()) {
    await client.exec(readFileSync(join(dir, file), "utf8"));
  }
  await db.insert(schema.listings).values(rows);
  await db.insert(schema.scrapeRuns).values([
    {
      status: "success",
      partial: false,
      finishedAt: new Date("2026-10-12T08:00:00Z"),
    },
    { status: "success", partial: true, finishedAt: new Date("2026-10-12T09:00:00Z") },
    { status: "failed", partial: false, finishedAt: new Date("2026-10-12T10:00:00Z") },
  ]);
  all = await getListingCards(rows.map((row) => row.id));
  active = all.filter((listing) => !listing.deleted);
});

afterAll(async () => {
  await client.close();
});

const INF = Number.POSITIVE_INFINITY;
const searches: Search[] = [];
const MAXES: Record<PriceMode, number[]> = {
  day: [100, 500, 800, 801, 2999, INF],
  month: [2000, 15_000, 16_000, INF],
  short: [2000, 9000, 15_000, INF],
};
for (const mode of PRICE_MODES) {
  for (const max of MAXES[mode]) {
    for (const call of [false, true]) {
      for (const sort of ["price-asc", "price-desc", "updated"] as const) {
        searches.push({ ...DEFAULT_SEARCH, mode, max, call, sort });
      }
    }
  }
  // Type and source filters (all, subsets, and the null-type-as-apartment case).
  const typeSets: TypeKey[][] = [["apartment"], ["condo", "house"], ["hotel", "business"]];
  for (const types of [...typeSets, [...TYPE_KEYS]]) {
    for (const sources of [["renthub"], ["propertyhub"], [...LISTING_SOURCES]] as const) {
      searches.push({ ...DEFAULT_SEARCH, mode, max: INF, call: true, types, sources });
    }
  }
}
const label = (search: Search) =>
  `${search.mode} max=${String(search.max)} call=${String(search.call)} ${search.sort} ` +
  `types=${search.types.join(",")} sources=${search.sources.join(",")}`;
const ids = (list: readonly { id: string }[]) => list.map((item) => item.id);

describe("fixture", () => {
  it("covers every case the filter distinguishes", () => {
    expect(all).toHaveLength(rows.length);
    expect(active.length).toBeLessThan(all.length);
    expect(active.some((listing) => !hasLocation(listing))).toBe(true);
    const types = new Set(active.flatMap((l) => [l.daily.type, l.monthly.type, l.short.type]));
    expect([...types].toSorted()).toEqual([
      "AMOUNT",
      "CALL",
      "NONE",
      "NO_DAILY_RENTAL",
      "NO_MONTHLY_RENTAL",
    ]);
    expect(active.some((l) => l.daily.type === "AMOUNT" && l.daily.min === null)).toBe(true);
    expect(active.some((l) => l.refreshedAt === null)).toBe(true);
    expect(active.some((l) => l.propertyType === null)).toBe(true);
    expect(new Set(active.map((l) => l.source))).toEqual(new Set(LISTING_SOURCES));
    expect(active.filter((l) => l.groupId !== null).length).toBeGreaterThan(10);
  });
});

describe("SQL filter and sort match applySearch", () => {
  it.each(searches.map((search) => [label(search), search] as const))("%s", async (_, search) => {
    const expected = applySearch(active, search);
    const expectedPins = expected.filter(hasLocation);
    const everywhere = { south: 5.5, west: 97.3, north: 20.6, east: 105.7 };

    const pins = await getPins(everywhere, search);
    expect(ids(pins.map(([id]) => ({ id })))).toEqual(ids(expectedPins));
    for (const [id, lat, lng, priceMin, kind] of pins) {
      const listing = expectedPins.find((item) => item.id === id);
      if (!listing) throw new Error(`unexpected pin ${id}`);
      const range = modePrice(listing, search.mode);
      expect(kind).toBe(range.type === "CALL" ? 1 : 0);
      expect(priceMin).toBe(range.type === "AMOUNT" ? (range.min ?? range.max) : null);
      expect(lat).toBeCloseTo(listing.lat, 6);
      expect(lng).toBeCloseTo(listing.lng, 6);
    }

    const totals = await getSearchTotals(search);
    expect(totals).toEqual({
      total: expectedPins.length,
      noLocationTotal: expected.length - expectedPins.length,
    });

    const noLocation = await getNoLocationPage(search, 0, 50);
    expect(ids(noLocation.listings)).toEqual(
      ids(expected.filter((listing) => !hasLocation(listing))),
    );
    expect(oneListingPerGroup(active.filter((l) => matchesSearch(l, search)))).toHaveLength(
      expected.length,
    );
  });

  it("filters pins by bbox", async () => {
    const search: Search = {
      ...DEFAULT_SEARCH,
      mode: "day",
      max: INF,
      call: true,
      sort: "price-asc",
    };
    const bbox = { south: 18.75, west: 98.95, north: 18.85, east: 99.05 };
    const pins = await getPins(bbox, search);
    const expected = applySearch(active, search).filter((listing) => inBounds(listing, bbox));
    expect(ids(pins.map(([id]) => ({ id })))).toEqual(ids(expected));
    expect(pins.length).toBeGreaterThan(0);
    expect(pins.length).toBeLessThan((await getPins(THAILAND_BOX, search)).length);
  });
});

const THAILAND_BOX = { south: 5.5, west: 97.3, north: 20.6, east: 105.7 };

describe("duplicate groups", () => {
  const pairBox = { south: 18.79, west: 98.99, north: 18.81, east: 99.01 };
  const pinIds = async (search: Search) =>
    (await getPins(pairBox, search)).map(([id]) => id).filter((id) => id.endsWith("9001"));
  const open: Search = { ...DEFAULT_SEARCH, max: INF };

  it("returns one pin per group: the canonical member when it matches", async () => {
    expect(await pinIds(open)).toEqual(["9001"]);
    expect(await pinIds({ ...open, sources: ["renthub"] })).toEqual(["9001"]);
  });

  it("falls back to the matching member when the canonical one is filtered out", async () => {
    expect(await pinIds({ ...open, max: 500 })).toEqual(["ph-9001"]);
    expect(await pinIds({ ...open, sources: ["propertyhub"] })).toEqual(["ph-9001"]);
    expect(await pinIds({ ...open, types: ["condo"] })).toEqual(["ph-9001"]);
    expect(await pinIds({ ...open, max: 300 })).toEqual([]);
  });

  it("counts a group once", async () => {
    const totals = await getSearchTotals(open);
    const grouped = active.filter((l) => matchesSearch(l, open) && hasLocation(l)).length;
    expect(totals.total).toBeLessThan(grouped);
  });

  it("lists the other active members as alternates, with their contacts", async () => {
    const [card] = await getListingCards(["9001"]);
    expect(card.groupId).toBe("9001");
    expect(card.contacts).toEqual({ name: "Owner", phones: ["0800000000"] });
    expect(card.alternates).toEqual([
      {
        id: "ph-9001",
        source: "propertyhub",
        slug: "pair-ph-9001",
        contacts: { name: "Agent", lineId: "fakeline", isAgency: true },
      },
    ]);
    const [alt] = await getListingCards(["ph-9001"]);
    expect(alt.alternates.map((a) => a.id)).toEqual(["9001"]);
    expect(alt.propertyType).toBe("CONDO");
  });

  it("leaves soft-deleted members out of alternates and standalone cards without any", async () => {
    // rows 60 (canonical) and 61 (deleted) form a group.
    const [card] = await getListingCards([rows[60].id]);
    expect(card.alternates).toEqual([]);
    const standalone = all.find((l) => l.groupId === null);
    expect(standalone?.alternates).toEqual([]);
  });
});

describe("cards, paging, last scrape", () => {
  it("returns cards by id with soft-deleted ones, omitting unknown ids", async () => {
    const deleted = all.find((listing) => listing.deleted);
    if (!deleted) throw new Error("fixture needs a deleted listing");
    const cards = await getListingCards([deleted.id, "unknown", rows[1].id, deleted.id]);
    expect(ids(cards).toSorted()).toEqual([deleted.id, rows[1].id].toSorted());
    expect(cards.find((card) => card.id === deleted.id)?.deleted).toBe(true);
    expect(cards[0].pictures).toEqual([`/listing_picture/${cards[0].id}.jpg`]);
    expect(await getListingCards([])).toEqual([]);
  });

  it("pages through listings without location", async () => {
    const search: Search = {
      ...DEFAULT_SEARCH,
      mode: "day",
      max: INF,
      call: true,
      sort: "updated",
    };
    const expected = ids(applySearch(active, search).filter((listing) => !hasLocation(listing)));
    expect(expected.length).toBeGreaterThan(2);
    const seen: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = await getNoLocationPage(search, offset, 2);
      expect(page.listings.length).toBeLessThanOrEqual(2);
      seen.push(...ids(page.listings));
      offset = page.nextOffset;
    }
    expect(seen).toEqual(expected);
    const past = await getNoLocationPage(search, 1000, 20);
    expect(past).toEqual({ listings: [], nextOffset: null });
  });

  it("reads the last successful full scrape", async () => {
    expect(await getLastScrapeAt()).toBe("2026-10-12T08:00:00.000Z");
  });
});
