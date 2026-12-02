/**
 * Duplicate grouping: the same rental listed on several sources becomes one group, so the UI can
 * show one card with a source toggle. `listings.group_id` is null for a standalone listing and
 * the canonical listing's id for every member of a group (the canonical one included).
 *
 * Stub until plan 18 implements the matching; the full scrape (`index.ts`) and the refresh
 * (plan 19) already call it after their writes.
 */
import type { Db } from "@/lib/db/client";

export interface DuplicateGroupsResult {
  /** Groups with at least two listings. */
  groups: number;
  /** Listings that belong to a group. */
  listings: number;
}

export async function assignDuplicateGroups(_db: Db): Promise<DuplicateGroupsResult> {
  return { groups: 0, listings: 0 };
}
