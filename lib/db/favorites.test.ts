/** The favorites queries on an in-memory Postgres (PGlite) created from the drizzle migrations. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Db } from "./client";
import * as schema from "./schema";

vi.mock("server-only", () => ({}));

const { addFavorite, listFavoriteIds, removeFavorite } = await import("./favorites");

const client = new PGlite();
const db = drizzle(client, { schema }) as unknown as Db;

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

describe("favorites", () => {
  it("adds idempotently, lists oldest first and removes", async () => {
    await addFavorite("12", db);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await addFavorite("ph-34", db);
    await addFavorite("12", db);
    expect(await listFavoriteIds(db)).toEqual(["12", "ph-34"]);

    await removeFavorite("12", db);
    await removeFavorite("missing", db);
    expect(await listFavoriteIds(db)).toEqual(["ph-34"]);
  });
});
