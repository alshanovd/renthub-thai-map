import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";

import {
  assignDuplicateGroups,
  distanceM,
  editDistance,
  findDuplicateGroups,
  findDuplicatePairs,
  jaccard,
  nameTokens,
  namesMatch,
  pricesConflict,
  pricesMatch,
  type DedupeRow,
} from "./dedupe";

const BASE = { lat: 18.8, lng: 98.97 };
/** Offsets `meters` north of the base point. */
const north = (meters: number) => ({ lat: BASE.lat + meters / 111_195, lng: BASE.lng });

let seq = 0;
function row(patch: Partial<DedupeRow> & Pick<DedupeRow, "id">): DedupeRow {
  seq++;
  return {
    source: "renthub",
    name: "Somewhere",
    title: null,
    ...BASE,
    monthlyMin: null,
    firstSeenAt: new Date(Date.UTC(2026, 0, seq)),
    ...patch,
  };
}

describe("name matching", () => {
  it("drops generic words, punctuation and accents", () => {
    expect(nameTokens("The Astra Condominium, Chiang Mai")).toEqual(["astra"]);
    expect(nameTokens("Baan Suan Apartment for rent – room 2")).toEqual(["baan", "suan", "2"]);
    expect(nameTokens("Café Résidence")).toEqual(["cafe", "residence"]);
    expect(nameTokens("อพาร์ทเม้นท์บ้านสวน เชียงใหม่")).toEqual(["บ้านสวน"]);
    expect(nameTokens("")).toEqual([]);
  });

  it("matches by Jaccard or containment", () => {
    expect(jaccard(["a", "b"], ["a", "b", "c"])).toBeCloseTo(2 / 3);
    expect(namesMatch(nameTokens("Astra Condo"), nameTokens("The Astra Condominium"))).toBe(true);
    expect(namesMatch(nameTokens("Baan Suan Place"), nameTokens("Baan Suan"))).toBe(true);
    expect(namesMatch(nameTokens("Dcondo Rin"), nameTokens("D Condo Rin"))).toBe(false);
    expect(namesMatch(nameTokens("Smile Place"), nameTokens("Happy Place"))).toBe(false);
    expect(namesMatch(nameTokens("บ้านสวนอพาร์ทเม้นท์"), nameTokens("อพาร์ทเมนท์บ้านสวน"))).toBe(true);
    // A short name inside a longer one is not enough.
    expect(namesMatch(nameTokens("Nim"), nameTokens("Nimman Hill"))).toBe(false);
    expect(namesMatch(nameTokens("Condo"), nameTokens("Apartment"))).toBe(false);
    // Nor a place name inside another building's name (real near-misses).
    expect(namesMatch(nameTokens("Suan Dok Apartment"), nameTokens("One Plus Suandok Life"))).toBe(
      false,
    );
    expect(
      namesMatch(
        nameTokens("SANSAI Room for rent"),
        nameTokens("Detached House for Rent in Sansai, close to the city"),
      ),
    ).toBe(false);
    expect(namesMatch(nameTokens("Hill Place"), nameTokens("JC Hill Place"))).toBe(true);
  });

  it("matches spelling variants", () => {
    expect(namesMatch(nameTokens("Viangping Mansion"), nameTokens("Vien Ping Mansion"))).toBe(true);
    expect(
      namesMatch(
        nameTokens('"The Chalatte" Loft : Punna Resident 3 CMU'),
        nameTokens("Punna Residence 3 @ CMU"),
      ),
    ).toBe(true);
    expect(editDistance("kitten", "sitting")).toBe(3);
  });

  it("compares monthly prices within 5%, and flags prices more than 2x apart", () => {
    expect(pricesMatch(10000, 10400)).toBe(true);
    expect(pricesMatch(10000, 10600)).toBe(false);
    expect(pricesMatch(null, 10000)).toBe(false);
    expect(pricesConflict(7500, 30000)).toBe(true);
    expect(pricesConflict(3500, 6500)).toBe(false);
    expect(pricesConflict(null, 30000)).toBe(false);
  });

  it("measures distance in meters", () => {
    expect(distanceM(BASE, north(80))).toBeCloseTo(80, 0);
  });
});

describe("findDuplicateGroups", () => {
  it("groups listings of different sources by name within 80 m", () => {
    const rows = [
      row({ id: "1", name: "The Astra Condominium" }),
      row({ id: "ph-9", source: "propertyhub", name: "Astra Condo", ...north(60) }),
    ];
    expect(findDuplicateGroups(rows)).toEqual([{ canonicalId: "1", memberIds: ["1", "ph-9"] }]);
  });

  it("does not match the same source, far listings or different names", () => {
    expect(
      findDuplicatePairs([
        row({ id: "1", name: "Astra" }),
        row({ id: "2", name: "Astra", ...north(10) }),
        row({ id: "ph-1", source: "propertyhub", name: "Astra", ...north(200) }),
        row({ id: "ph-2", source: "propertyhub", name: "Other place", ...north(5) }),
      ]),
    ).toEqual([]);
  });

  it("rejects a name match whose monthly prices are more than 2x apart", () => {
    const rows = [
      row({ id: "1", name: "Viangping Mansion", monthlyMin: 7500 }),
      row({ id: "ph-1", source: "propertyhub", name: "Vien Ping Mansion", monthlyMin: 30000 }),
      row({ id: "ph-2", source: "propertyhub", name: "Vien Ping Mansion", monthlyMin: null }),
    ];
    expect(findDuplicatePairs(rows).map((p) => p.b)).toEqual(["ph-2"]);
  });

  it("matches by price only within 25 m", () => {
    const rows = [
      row({ id: "1", name: "บ้านสวน", monthlyMin: 10000 }),
      row({
        id: "ph-1",
        source: "propertyhub",
        name: "Garden House",
        monthlyMin: 10300,
        ...north(20),
      }),
      row({
        id: "ph-2",
        source: "propertyhub",
        name: "Garden Home",
        monthlyMin: 10000,
        ...north(40),
      }),
    ];
    expect(findDuplicatePairs(rows)).toEqual([
      { a: "1", b: "ph-1", distanceM: 20, reason: "price" },
    ]);
  });

  it("unions chains and picks the renthub member as canonical", () => {
    const rows = [
      row({ id: "ph-1", source: "propertyhub", name: "Astra" }),
      row({ id: "20", name: "Astra", ...north(30) }),
      row({ id: "ph-2", source: "propertyhub", name: "Astra", ...north(60) }),
    ];
    expect(findDuplicateGroups(rows)).toEqual([
      { canonicalId: "20", memberIds: ["20", "ph-1", "ph-2"] },
    ]);
  });

  it("picks the earliest first-seen member when there is no renthub one", () => {
    const rows = [
      row({
        id: "ph-1",
        source: "propertyhub",
        name: "Astra",
        firstSeenAt: new Date("2026-05-01"),
      }),
      row({
        id: "x-1",
        source: "other" as never,
        name: "Astra",
        firstSeenAt: new Date("2026-01-01"),
      }),
    ];
    expect(findDuplicateGroups(rows)).toEqual([{ canonicalId: "x-1", memberIds: ["ph-1", "x-1"] }]);
  });
});

describe("assignDuplicateGroups", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const { listings } = schema;

  beforeAll(async () => {
    const dir = join(process.cwd(), "drizzle");
    for (const file of readdirSync(dir)
      .filter((name) => name.endsWith(".sql"))
      .toSorted()) {
      await client.exec(readFileSync(join(dir, file), "utf8"));
    }
  });

  afterAll(async () => {
    await client.close();
  });

  const insert = (
    id: string,
    patch: Partial<typeof listings.$inferInsert> & { lat?: number | null; lng?: number | null },
  ) =>
    db.insert(listings).values({
      id,
      slug: id,
      name: "Astra",
      dailyType: "AMOUNT",
      monthlyType: "AMOUNT",
      detailFetchedAt: new Date(),
      ...BASE,
      ...patch,
    });

  it("writes the canonical id to members and clears stale groups", async () => {
    await insert("1", {});
    await insert("ph-1", { source: "propertyhub", ...north(30) });
    await insert("2", { name: "Elsewhere", groupId: "old", ...north(500) });
    await insert("ph-2", { source: "propertyhub", groupId: "old", deletedAt: new Date() });
    await insert("3", { lat: null, lng: null });

    expect(await assignDuplicateGroups(db as unknown as Db)).toEqual({ groups: 1, listings: 2 });
    const groups = Object.fromEntries(
      (await db.select({ id: listings.id, groupId: listings.groupId }).from(listings)).map((r) => [
        r.id,
        r.groupId,
      ]),
    );
    expect(groups).toEqual({ "1": "1", "ph-1": "1", "2": null, "ph-2": null, "3": null });

    // Idempotent; and with no groups left every group is cleared.
    expect(await assignDuplicateGroups(db as unknown as Db)).toEqual({ groups: 1, listings: 2 });
    await db.delete(listings);
    await insert("4", { groupId: "4" });
    expect(await assignDuplicateGroups(db as unknown as Db)).toEqual({ groups: 0, listings: 0 });
    const [left] = await db.select({ groupId: listings.groupId }).from(listings);
    expect(left?.groupId).toBeNull();
  });
});
