import "server-only";

import { asc, eq } from "drizzle-orm";

import { getDb, type Db } from "./client";
import { favorites } from "./schema";

/**
 * The shared favorites list (one for every visitor, no identity). Never cached: every read goes
 * to the database.
 */

/** Every favorite listing id, oldest first. */
export async function listFavoriteIds(db: Db = getDb()): Promise<string[]> {
  const rows = await db
    .select({ id: favorites.listingId })
    .from(favorites)
    .orderBy(asc(favorites.createdAt), asc(favorites.listingId));
  return rows.map((row) => row.id);
}

/** Adds a favorite; adding one that exists keeps its original `created_at`. */
export async function addFavorite(id: string, db: Db = getDb()): Promise<void> {
  await db.insert(favorites).values({ listingId: id }).onConflictDoNothing();
}

/** Removes a favorite (no-op when absent). */
export async function removeFavorite(id: string, db: Db = getDb()): Promise<void> {
  await db.delete(favorites).where(eq(favorites.listingId, id));
}
