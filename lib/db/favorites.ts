import "server-only";

import { and, asc, eq, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { getDb, type Db } from "./client";
import { favorites, listings } from "./schema";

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

/**
 * The other members of each favorite's duplicate group (soft-deleted ones included), by
 * favorite id; favorites that aren't in a group are absent.
 */
export async function listFavoriteGroupMembers(
  db: Db = getDb(),
): Promise<Record<string, string[]>> {
  const own = alias(listings, "own");
  const member = alias(listings, "member");
  const rows = await db
    .select({ id: favorites.listingId, member: member.id })
    .from(favorites)
    .innerJoin(own, eq(own.id, favorites.listingId))
    .innerJoin(member, and(eq(member.groupId, own.groupId), ne(member.id, own.id)))
    .orderBy(asc(favorites.listingId), asc(member.id));
  const members: Record<string, string[]> = {};
  for (const row of rows) (members[row.id] ??= []).push(row.member);
  return members;
}

/** Adds a favorite; adding one that exists keeps its original `created_at`. */
export async function addFavorite(id: string, db: Db = getDb()): Promise<void> {
  await db.insert(favorites).values({ listingId: id }).onConflictDoNothing();
}

/** Removes a favorite (no-op when absent). */
export async function removeFavorite(id: string, db: Db = getDb()): Promise<void> {
  await db.delete(favorites).where(eq(favorites.listingId, id));
}
