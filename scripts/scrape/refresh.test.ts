/**
 * `runRefresh` against fake sources and an in-memory Postgres (PGlite) built from the drizzle
 * migrations: the detail queue, the rolling re-fetch, the time budget, per-source soft deletes,
 * search-result contacts and the run lock.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { queryLastScrapeAt } from "@/lib/listings/query";

import { planRefresh, ROLLING_MIN_AGE_MS, runRefresh, type RefreshSummary } from "./refresh";
import type { ListingResult, ListingRow, SearchItem, SourceDefinition } from "./sources/types";

const client = new PGlite();
const db = drizzle(client, { schema }) as unknown as Db;
const { listings, scrapeRuns } = schema;

const T1 = new Date("2026-11-01T00:00:00.000Z");
const T2 = new Date("2026-11-20T00:00:00.000Z");
const LONG_AGO = new Date("2026-10-01T00:00:00.000Z");
const HOUR = 60 * 60 * 1000;

type Page = SearchItem[] | Error;

interface FakeOptions {
  /** Detail result per id (default: an ok row named `fresh <id>`). */
  detail?: (item: SearchItem, now: Date) => ListingResult;
  /** Called before every detail fetch (advance a fake clock). */
  onDetail?: () => void;
}

/** A source whose search pages are plain data; records the order of detail fetches. */
function fakeSource(
  name: schema.ListingSource,
  pages: Record<string, Page[]>,
  options: FakeOptions = {},
): SourceDefinition & { fetched: string[] } {
  const fetched: string[] = [];
  const searches = Object.keys(pages).map((key) => ({ key, label: key }));
  return {
    name,
    searches,
    fetched,
    create: () => ({
      name,
      searches,
      stats: { networkRequests: 0, cacheHits: 0, buildIdRefreshes: 0, htmlFallbacks: 0 },
      async fetchSearchPage(search, page) {
        const all = pages[search.key] ?? [];
        const result = all[page - 1];
        if (result instanceof Error) throw result;
        return { items: result ?? [], totalPages: all.length, totalCount: 0, fromCache: false };
      },
      // Like renthub: two ids may share one detail page.
      detailKey: (item) => item.slug,
      async fetchListing(item, { searches: seenIn, now }): Promise<ListingResult> {
        options.onDetail?.();
        fetched.push(item.id);
        if (options.detail) return options.detail(item, now);
        const row: ListingRow = {
          id: item.id,
          source: name,
          slug: item.slug,
          name: `fresh ${item.id}`,
          dailyType: "AMOUNT",
          monthlyType: "AMOUNT",
          renthubUpdatedAt: item.updatedAt,
          detailFetchedAt: now,
          firstSeenAt: now,
          lastSeenAt: now,
          sourceSearches: [...seenIn],
          ...(item.contacts ? { contacts: item.contacts } : {}),
        };
        return { status: "ok", row, noLocation: false, fromCache: false };
      },
    }),
  };
}

const item = (id: string, updatedAt: Date | null = T1, extra: Partial<SearchItem> = {}) => ({
  id,
  slug: `slug-${id}`,
  updatedAt,
  ...extra,
});

/** A stored row as a previous run left it. */
const stored = (id: string, overrides: Partial<ListingRow> = {}): ListingRow => ({
  id,
  slug: `slug-${id}`,
  name: `old ${id}`,
  dailyType: "AMOUNT",
  monthlyType: "AMOUNT",
  renthubUpdatedAt: T1,
  detailFetchedAt: new Date(),
  firstSeenAt: LONG_AGO,
  lastSeenAt: LONG_AGO,
  sourceSearches: ["daily"],
  ...overrides,
});

async function get(id: string) {
  const [found] = await db.select().from(listings).where(eq(listings.id, id));
  return found;
}

async function latestRun() {
  const [run] = await db.select().from(scrapeRuns).orderBy(desc(scrapeRuns.id)).limit(1);
  return run;
}

function done(summary: RefreshSummary) {
  if (summary.status === "busy") throw new Error("unexpected busy");
  return summary;
}

const refresh = (
  sources: SourceDefinition[],
  extra: Partial<Parameters<typeof runRefresh>[0]> = {},
) => runRefresh({ budgetMs: 60_000, cache: null, sources, db, concurrency: 1, ...extra });

beforeAll(async () => {
  const dir = join(process.cwd(), "drizzle");
  for (const file of readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .toSorted()) {
    await client.exec(readFileSync(join(dir, file), "utf8"));
  }
});

beforeEach(async () => {
  await db.delete(listings);
  await db.delete(scrapeRuns);
});

afterAll(async () => {
  await client.close();
});

describe("planRefresh", () => {
  it("queues new, then changed, then reappeared; an unknown updatedAt never triggers a refetch", () => {
    const fetchedAt = new Date("2026-12-01T00:00:00.000Z");
    const state = (updatedAt: Date | null, deletedAt: Date | null = null) => ({
      updatedAt,
      deletedAt,
      detailFetchedAt: fetchedAt,
    });
    const listed = [
      item("reappeared", T1),
      item("changed", T2),
      item("same", T1),
      item("unknown-item", null),
      item("unknown-db", T2),
      item("new", null),
    ].map((i) => ({ item: i, searches: ["daily"] }));
    const plan = planRefresh(
      listed,
      new Map([
        ["reappeared", state(T1, T1)],
        ["changed", state(T1)],
        ["same", state(T1)],
        ["unknown-item", state(T1)],
        ["unknown-db", state(null)],
      ]),
      new Date("2026-12-02T00:00:00.000Z"),
    );
    expect(plan.queue.map((e) => [e.item.id, e.reason])).toEqual([
      ["new", "new"],
      ["changed", "changed"],
      ["reappeared", "reappeared"],
    ]);
    expect(plan.unchanged.map((e) => e.item.id)).toEqual(["same", "unknown-item", "unknown-db"]);
    expect(plan.rolling).toHaveLength(3);
  });
});

describe("runRefresh", () => {
  it("fetches details only for new, changed and reappeared listings", async () => {
    await db
      .insert(listings)
      .values([
        stored("same"),
        stored("changed"),
        stored("reappeared", { deletedAt: T1 }),
        stored("vanished"),
        stored("gone-now"),
      ]);
    const source = fakeSource(
      "renthub",
      {
        daily: [
          [item("same"), item("changed", T2), item("reappeared")],
          [item("new"), item("gone-now", T2)],
        ],
      },
      {
        detail: (i, now) =>
          i.id === "gone-now"
            ? { status: "gone", reason: "redirect" }
            : {
                status: "ok",
                row: stored(i.id, {
                  name: `fresh ${i.id}`,
                  renthubUpdatedAt: i.updatedAt,
                  lastSeenAt: now,
                }),
                noLocation: false,
                fromCache: false,
              },
      },
    );

    const summary = done(await refresh([source]));

    expect(source.fetched).toEqual(["new", "changed", "gone-now", "reappeared"]);
    expect(summary).toMatchObject({
      status: "success",
      partial: false,
      listed: 5,
      upserted: 3,
      rolling: 0,
      queueLeft: 0,
      // gone-now (gone detail) + vanished (missing from every search)
      softDeleted: 2,
      changed: true,
      duplicateGroups: { groups: 0, listings: 0 },
    });
    expect(summary.sources[0]?.queued).toEqual({ new: 1, changed: 2, reappeared: 1 });

    const run = await latestRun();
    expect(run).toMatchObject({ kind: "refresh", status: "success", partial: false, upserted: 3 });
    const startedAt = run!.startedAt;
    expect(await get("same")).toMatchObject({
      name: "old same",
      lastSeenAt: startedAt,
      deletedAt: null,
    });
    expect(await get("changed")).toMatchObject({ name: "fresh changed", renthubUpdatedAt: T2 });
    expect(await get("reappeared")).toMatchObject({ name: "fresh reappeared", deletedAt: null });
    expect(await get("new")).toMatchObject({ name: "fresh new" });
    expect((await get("vanished"))?.deletedAt).not.toBeNull();
    expect((await get("gone-now"))?.deletedAt).not.toBeNull();
  });

  it("spends the rest of the budget re-fetching the oldest details", async () => {
    const recent = new Date(Date.now() - HOUR);
    await db
      .insert(listings)
      .values([
        stored("old", { detailFetchedAt: new Date(Date.now() - 2 * ROLLING_MIN_AGE_MS) }),
        stored("oldest", { detailFetchedAt: LONG_AGO }),
        stored("recent", { detailFetchedAt: recent }),
      ]);
    const source = fakeSource("renthub", {
      daily: [[item("old"), item("recent"), item("new"), item("oldest")]],
    });

    const summary = done(await refresh([source]));

    expect(source.fetched).toEqual(["new", "oldest", "old"]);
    expect(summary).toMatchObject({ upserted: 3, rolling: 2, queueLeft: 0, partial: false });
    expect(await get("oldest")).toMatchObject({ name: "fresh oldest" });
    expect(await get("recent")).toMatchObject({ name: "old recent" });
  });

  it("counts a detail page shared by a queued and a rolling id as queue work", async () => {
    await db.insert(listings).values(stored("known", { detailFetchedAt: LONG_AGO }));
    const source = fakeSource("renthub", {
      daily: [[item("known", T1, { slug: "shared" }), item("twin", T1, { slug: "shared" })]],
    });

    const summary = done(await refresh([source]));

    expect(source.fetched).toEqual(["twin"]);
    expect(summary).toMatchObject({ rolling: 0, queueLeft: 0 });
  });

  it("stops at the budget, leaves the queue for later and marks the run partial", async () => {
    await db.insert(listings).values(stored("changed"));
    let clock = 0;
    const source = fakeSource(
      "renthub",
      { daily: [[item("a"), item("b"), item("changed", T2), item("c")]] },
      { onDetail: () => (clock += 1000) },
    );

    const summary = done(await refresh([source], { budgetMs: 1500, now: () => clock }));

    // Two fetches start before the budget (t=0, t=1000); none after t=2000.
    expect(source.fetched).toEqual(["a", "b"]);
    expect(summary).toMatchObject({ status: "success", partial: true, upserted: 2, queueLeft: 2 });
    const run = await latestRun();
    expect(run).toMatchObject({ partial: true, status: "success" });
    expect(run?.error).toContain("queue left: 2");
    // Not reached, but seen: kept active with a fresh last_seen_at.
    expect(await get("changed")).toMatchObject({
      name: "old changed",
      deletedAt: null,
      lastSeenAt: run!.startedAt,
    });
    // A partial refresh still moves the "Updated" stamp.
    expect(await queryLastScrapeAt(db)).toBe(run!.finishedAt!.toISOString());
  });

  it("skips the soft delete only for the source with an incomplete search", async () => {
    await db
      .insert(listings)
      .values([
        stored("r-seen"),
        stored("r-missing"),
        stored("ph-missing", { source: "propertyhub", sourceSearches: ["ph-condo"] }),
      ]);
    const renthub = fakeSource("renthub", {
      daily: [[item("r-seen")]],
      monthly: [[item("r-seen")], new Error("HTTP 500")],
    });
    const propertyhub = fakeSource("propertyhub", { "ph-condo": [[item("ph-seen", T1)]] });

    const summary = done(await refresh([renthub, propertyhub]));

    expect(summary).toMatchObject({ status: "success", partial: true, softDeleted: 1 });
    expect(summary.sources[0]?.completeSearches).toEqual(["daily"]);
    expect(summary.sources[0]?.failedSearches).toEqual([{ key: "monthly", error: "HTTP 500" }]);
    expect((await get("r-missing"))?.deletedAt).toBeNull();
    expect((await get("ph-missing"))?.deletedAt).not.toBeNull();
    expect(await get("ph-seen")).toMatchObject({ source: "propertyhub", deletedAt: null });
  });

  it("keeps a listing missing from search results until it has been unseen for the grace period", async () => {
    const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000);
    await db
      .insert(listings)
      .values([
        stored("seen-12h-ago", { lastSeenAt: hoursAgo(12) }),
        stored("seen-48h-ago", { lastSeenAt: hoursAgo(48) }),
      ]);
    const source = fakeSource("renthub", {
      daily: [[item("other")]],
      monthly: [[]],
      short: [[]],
    });

    const summary = done(await refresh([source]));

    expect(summary.softDeleted).toBe(1);
    expect((await get("seen-12h-ago"))?.deletedAt).toBeNull();
    expect((await get("seen-48h-ago"))?.deletedAt).not.toBeNull();
  });

  it("merges contacts from search results only where they changed", async () => {
    await db.insert(listings).values([
      stored("ph-1", { source: "propertyhub", contacts: { name: "Old" } }),
      stored("ph-2", { source: "propertyhub", contacts: { name: "Same" } }),
      stored("ph-3", {
        source: "propertyhub",
        contacts: { name: "Wa", phones: ["0800000000"], whatsapp: "66800000000" },
      }),
    ]);
    const source = fakeSource("propertyhub", {
      "ph-condo": [
        [
          item("ph-1", T1, { contacts: { name: "New", phones: ["0812345678"] } }),
          item("ph-2", T1, { contacts: { name: "Same" } }),
          // Search results carry no WhatsApp: the stored one must survive.
          item("ph-3", T1, { contacts: { name: "Wa", phones: ["0800000000"] } }),
        ],
      ],
    });

    const summary = done(await refresh([source]));

    expect(summary.contactsUpdated).toBe(1);
    expect(source.fetched).toEqual([]);
    expect((await get("ph-1"))?.contacts).toEqual({ name: "New", phones: ["0812345678"] });
    expect((await get("ph-2"))?.contacts).toEqual({ name: "Same" });
    expect((await get("ph-3"))?.contacts).toEqual({
      name: "Wa",
      phones: ["0800000000"],
      whatsapp: "66800000000",
    });
  });

  it("returns busy while another run is running, and retires a stale one", async () => {
    const source = fakeSource("renthub", { daily: [[item("a")]] });
    const [recent] = await db
      .insert(scrapeRuns)
      .values({ status: "running", startedAt: new Date(Date.now() - 5 * 60 * 1000) })
      .returning();

    const busy = await refresh([source]);
    expect(busy).toEqual({
      status: "busy",
      runningRunId: recent!.id,
      runningSince: recent!.startedAt.toISOString(),
    });
    expect(source.fetched).toEqual([]);
    expect(await db.select().from(scrapeRuns)).toHaveLength(1);

    await db
      .update(scrapeRuns)
      .set({ startedAt: new Date(Date.now() - 20 * 60 * 1000) })
      .where(eq(scrapeRuns.id, recent!.id));
    const summary = await refresh([source]);
    expect(summary.status).toBe("success");
    const [stale] = await db.select().from(scrapeRuns).where(eq(scrapeRuns.id, recent!.id));
    expect(stale).toMatchObject({ status: "failed", error: "stale" });
  });

  it("fails the run when no search page loads", async () => {
    await db.insert(listings).values(stored("kept"));
    const source = fakeSource("renthub", { daily: [new Error("HTTP 503")] });

    const summary = done(await refresh([source]));

    expect(summary).toMatchObject({ status: "failed", listed: 0, softDeleted: 0 });
    expect((await get("kept"))?.deletedAt).toBeNull();
    expect(await queryLastScrapeAt(db)).toBeNull();
  });
});
