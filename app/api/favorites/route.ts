import { connection, type NextRequest } from "next/server";

import {
  addFavorite,
  listFavoriteGroupMembers,
  listFavoriteIds,
  removeFavorite,
} from "@/lib/db/favorites";
import { apiError, apiJsonNoStore } from "@/lib/listings/api-http";
import { listingIdFrom, ParamError } from "@/lib/listings/api-params";
import type { FavoritesResponse } from "@/lib/listings/types";

/**
 * The shared favorites list. Never cached: `GET` waits for a request (`connection()`), and
 * `PUT`/`DELETE` are always dynamic. Every method replies with the full list and, for grouped
 * favorites, the other members of their duplicate group.
 */

async function favoritesResponse(): Promise<Response> {
  const [ids, members] = await Promise.all([listFavoriteIds(), listFavoriteGroupMembers()]);
  const body: FavoritesResponse = { ids, members };
  return apiJsonNoStore(body);
}

/** `GET` → `{ ids, members }`, ids oldest first. */
export async function GET(): Promise<Response> {
  try {
    await connection();
    return await favoritesResponse();
  } catch (error) {
    return apiError(error);
  }
}

/** `PUT` with JSON `{ id }` adds a favorite (idempotent) → `{ ids }`. */
export async function PUT(request: NextRequest): Promise<Response> {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ParamError('body must be JSON like {"id":"123"}');
    }
    const id = listingIdFrom(
      typeof body === "object" && body !== null ? (body as { id?: unknown }).id : undefined,
    );
    await addFavorite(id);
    return await favoritesResponse();
  } catch (error) {
    return apiError(error);
  }
}

/** `DELETE ?id=` removes a favorite (idempotent) → `{ ids }`. */
export async function DELETE(request: NextRequest): Promise<Response> {
  try {
    await removeFavorite(listingIdFrom(request.nextUrl.searchParams.get("id")));
    return await favoritesResponse();
  } catch (error) {
    return apiError(error);
  }
}
