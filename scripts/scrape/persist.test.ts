/**
 * Runs the scraper's writes on an in-memory Postgres (PGlite) created from the drizzle
 * migrations: upsert/markSeen `source_searches` replacement and the per-source soft delete.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";

import { createPersistence } from "./persist";
import type { ListingRow } from "./sources/types";

const client = new PGlite();
const db = drizzle(client, { schema });
const persistence = createPersistence(db as unknown as Db);
const { listings, scrapeRuns } = schema;

const RENTHUB = ["daily", "monthly", "short"];
const EARLIER = new Date("2026-12-01T00:00:00.000Z");
const RUN = new Date("2026-12-03T00:00:00.000Z");

const row = (id: string, overrides: Partial<ListingRow> = {}): ListingRow => ({
  id,
  slug: `slug-${id}`,
  name: `Listing ${id}`,
  dailyType: "AMOUNT",
  monthlyType: "AMOUNT",
  detailFetchedAt: EARLIER,
  firstSeenAt: EARLIER,
  lastSeenAt: EARLIER,
  sourceSearches: ["daily"],
  ...overrides,
});

async function get(id: string) {
  const [found] = await db.select().from(listings).where(eq(listings.id, id));
  return found;
}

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
});

afterAll(async () => {
  await client.close();
});

describe("upsertListings", () => {
  it("replaces source_searches within the run's scope and keeps other keys", async () => {
    await persistence.upsertListings([row("1", { sourceSearches: ["daily", "monthly"] })]);
    // A run of daily + short sees the listing only in short: daily goes, monthly stays.
    await persistence.upsertListings(
      [row("1", { sourceSearches: ["short"], lastSeenAt: RUN })],
      ["daily", "short"],
    );
    expect((await get("1"))?.sourceSearches).toEqual(["monthly", "short"]);

    // A full run replaces everything.
    await persistence.upsertListings([row("1", { sourceSearches: ["daily"] })], RENTHUB);
    expect((await get("1"))?.sourceSearches).toEqual(["daily"]);
  });

  it("writes the new columns, keeps first_seen_at and undeletes", async () => {
    await persistence.upsertListings([row("2", { deletedAt: EARLIER })]);
    await persistence.upsertListings(
      [
        row("2", {
          firstSeenAt: RUN,
          source: "renthub",
          propertyType: "HOTEL",
          shortType: "AMOUNT",
          shortMin: 6600,
          shortMax: 10000,
          shortTerms: { sixMonth: { type: "AMOUNT", min: 6600, max: 6600 } },
        }),
      ],
      RENTHUB,
    );
    expect(await get("2")).toMatchObject({
      firstSeenAt: EARLIER,
      deletedAt: null,
      source: "renthub",
      propertyType: "HOTEL",
      shortType: "AMOUNT",
      shortMin: 6600,
      shortTerms: { sixMonth: { type: "AMOUNT", min: 6600, max: 6600 } },
    });
  });

  it("defaults new rows to source renthub and no short contract", async () => {
    await db.insert(listings).values(row("3"));
    expect(await get("3")).toMatchObject({
      source: "renthub",
      propertyType: null,
      shortType: "NONE",
      shortTerms: {},
      contacts: {},
      groupId: null,
    });
  });

  it("overwrites contacts but keeps group_id", async () => {
    await persistence.upsertListings([row("4", { contacts: { phones: ["0800000000"] } })]);
    await db.update(listings).set({ groupId: "4" }).where(eq(listings.id, "4"));
    await persistence.upsertListings([row("4", { contacts: { email: "owner@example.com" } })]);
    expect(await get("4")).toMatchObject({
      contacts: { email: "owner@example.com" },
      groupId: "4",
    });
  });
});

describe("markSeen", () => {
  it("bumps last_seen_at and replaces searches in scope, optionally undeleting", async () => {
    await persistence.upsertListings([
      row("a", { sourceSearches: ["daily", "monthly"] }),
      row("b", { sourceSearches: ["daily"], deletedAt: EARLIER }),
    ]);
    await db.update(listings).set({ deletedAt: EARLIER }).where(eq(listings.id, "b"));
    await persistence.markSeen(
      [
        { id: "a", searches: ["short"] },
        { id: "b", searches: ["short", "daily"] },
      ],
      RUN,
      ["daily", "short"],
    );
    expect(await get("a")).toMatchObject({ lastSeenAt: RUN, sourceSearches: ["monthly", "short"] });
    expect(await get("b")).toMatchObject({
      sourceSearches: ["daily", "short"],
      deletedAt: EARLIER,
    });

    await persistence.markSeen([{ id: "b", searches: ["daily"] }], RUN, RENTHUB, {
      undelete: true,
    });
    expect(await get("b")).toMatchObject({ sourceSearches: ["daily"], deletedAt: null });
  });
});

describe("softDeleteMissing", () => {
  it("deletes only unseen rows of the source whose searches the run covered", async () => {
    await db
      .insert(listings)
      .values([
        row("seen", { lastSeenAt: RUN }),
        row("gone"),
        row("gone-short", { sourceSearches: ["monthly", "short"] }),
        row("also-monthly", { sourceSearches: ["daily", "monthly"] }),
        row("ph-1", { source: "propertyhub", sourceSearches: ["daily"] }),
        row("deleted", { deletedAt: EARLIER }),
      ]);

    // A daily-only run can't tell whether "also-monthly" is still in the monthly search.
    expect(await persistence.softDeleteMissing(RUN, "renthub", ["daily"])).toBe(1);
    expect((await get("gone"))?.deletedAt).not.toBeNull();
    expect((await get("also-monthly"))?.deletedAt).toBeNull();

    expect(await persistence.softDeleteMissing(RUN, "renthub", RENTHUB)).toBe(2);
    expect((await get("gone-short"))?.deletedAt).not.toBeNull();
    expect((await get("also-monthly"))?.deletedAt).not.toBeNull();
    expect((await get("seen"))?.deletedAt).toBeNull();
    // Other sources are never touched by a renthub run.
    expect((await get("ph-1"))?.deletedAt).toBeNull();
    expect((await get("deleted"))?.deletedAt).toEqual(EARLIER);
    expect(await persistence.softDeleteMissing(RUN, "renthub", [])).toBe(0);
  });
});

describe("runs", () => {
  it("records the run kind", async () => {
    const full = await persistence.startRun(RENTHUB, false);
    const refresh = await persistence.startRun(RENTHUB, true, "refresh");
    const rows = await db.select({ id: scrapeRuns.id, kind: scrapeRuns.kind }).from(scrapeRuns);
    expect(rows).toEqual(
      expect.arrayContaining([
        { id: full.id, kind: "full" },
        { id: refresh.id, kind: "refresh" },
      ]),
    );
  });
});
