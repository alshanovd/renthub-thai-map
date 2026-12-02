/**
 * Database writes for the scraper (Neon over HTTP: no interactive transactions, so each
 * statement is atomic on its own).
 */
import {
  and,
  arrayContained,
  eq,
  getTableColumns,
  inArray,
  isNull,
  lt,
  sql,
  type SQL,
} from "drizzle-orm";

import { getDb, type Db } from "@/lib/db/client";
import {
  listings,
  scrapeRuns,
  type ListingSource,
  type NewListing,
  type ScrapeRunKind,
  type ScrapeRunStatus,
} from "@/lib/db/schema";

export const UPSERT_CHUNK_SIZE = 100;

export interface RunStats {
  listCount: number;
  detailCount: number;
  upserted: number;
  noLocation: number;
  softDeleted: number;
}

export interface StartedRun {
  id: number;
  startedAt: Date;
}

/**
 * Columns never overwritten by an upsert. `groupId` belongs to `assignDuplicateGroups`
 * (`dedupe.ts`), not to a source's rows.
 */
const KEEP_ON_UPDATE = new Set<string>([
  "id",
  "firstSeenAt",
  "sourceSearches",
  "deletedAt",
  "groupId",
]);

/** `array['a', 'b']::text[]` (a drizzle array param would expand to a `($1, $2)` list). */
const textArray = (values: readonly string[]): SQL =>
  sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;

/**
 * New `source_searches`: the run's `seen` searches replace the old keys of the searches the run
 * covered (`scope`); keys of searches outside the scope are kept. Sorted, de-duplicated.
 */
export function replaceSearchesSql(seen: SQL, scope: readonly string[]): SQL {
  return sql`array(select s from unnest(${listings.sourceSearches}) as s where not (s = any(${textArray(scope)})) union select unnest(${seen}) order by 1)`;
}

/** `ON CONFLICT DO UPDATE SET` for every column except `KEEP_ON_UPDATE`; undeletes the row. */
function upsertSet(scope: readonly string[]): Record<string, SQL> {
  const set: Record<string, SQL> = {};
  for (const [key, column] of Object.entries(getTableColumns(listings))) {
    if (KEEP_ON_UPDATE.has(key)) continue;
    set[key] = sql.raw(`excluded."${column.name}"`);
  }
  set.sourceSearches = replaceSearchesSql(sql.raw("excluded.source_searches"), scope);
  set.deletedAt = sql`null`;
  return set;
}

/**
 * Where-clause of `softDeleteMissing`: active rows of `source` not seen since `runStartedAt`
 * whose every current search was covered by the run (`source_searches <@ searchKeys`), so a run
 * of some searches never deletes a listing that may still be in another one.
 */
export function softDeleteMissingWhere(
  runStartedAt: Date,
  source: ListingSource,
  searchKeys: readonly string[],
): SQL {
  return and(
    isNull(listings.deletedAt),
    eq(listings.source, source),
    lt(listings.lastSeenAt, runStartedAt),
    arrayContained(listings.sourceSearches, [...searchKeys]),
  ) as SQL;
}

/** A listing seen in a search whose detail was not upserted this run. */
export interface SeenListing {
  id: string;
  searches: readonly string[];
}

export function createPersistence(db: Db = getDb()) {
  /**
   * `startedAt` is generated here (millisecond precision, like the `last_seen_at` values written
   * from it) rather than by Postgres `now()` (microseconds), so `last_seen_at < started_at` is
   * false for every row seen in this run.
   */
  async function startRun(
    searches: readonly string[],
    partial: boolean,
    kind: ScrapeRunKind = "full",
  ): Promise<StartedRun> {
    const [run] = await db
      .insert(scrapeRuns)
      .values({ status: "running", kind, searches: [...searches], partial, startedAt: new Date() })
      .returning({ id: scrapeRuns.id, startedAt: scrapeRuns.startedAt });
    if (!run) throw new Error("failed to insert scrape_runs row");
    return run;
  }

  /**
   * Upserts in chunks of 100; returns the number of rows written. `scope` = the search keys this
   * run covered: `source_searches` is replaced within it (default: the rows' own searches only).
   */
  async function upsertListings(
    rows: readonly NewListing[],
    scope: readonly string[] = [...new Set(rows.flatMap((row) => row.sourceSearches ?? []))],
  ): Promise<number> {
    const set = upsertSet(scope);
    let written = 0;
    for (let i = 0; i < rows.length; i += UPSERT_CHUNK_SIZE) {
      const chunk = rows.slice(i, i + UPSERT_CHUNK_SIZE);
      const result = await db
        .insert(listings)
        .values(chunk)
        .onConflictDoUpdate({ target: listings.id, set })
        .returning({ id: listings.id });
      written += result.length;
    }
    return written;
  }

  /**
   * Bumps `last_seen_at` and replaces `source_searches` (within `scope`, as in `upsertListings`)
   * for listings seen in a search whose detail wasn't upserted this run (validation/network
   * failure, or not re-fetched by a refresh), so they are not mistaken for removed listings.
   * `undelete` also clears `deleted_at`. One statement per distinct search set.
   */
  async function markSeen(
    seen: readonly SeenListing[],
    seenAt: Date,
    scope: readonly string[],
    options: { undelete?: boolean } = {},
  ): Promise<void> {
    const groups = new Map<string, { searches: string[]; ids: string[] }>();
    for (const { id, searches } of seen) {
      const sorted = [...new Set(searches)].toSorted();
      const key = sorted.join("\u0000");
      const group = groups.get(key) ?? { searches: sorted, ids: [] };
      group.ids.push(id);
      groups.set(key, group);
    }
    for (const { searches, ids } of groups.values()) {
      for (let i = 0; i < ids.length; i += UPSERT_CHUNK_SIZE) {
        await db
          .update(listings)
          .set({
            lastSeenAt: seenAt,
            sourceSearches: replaceSearchesSql(textArray(searches), scope),
            ...(options.undelete ? { deletedAt: null } : {}),
          })
          .where(inArray(listings.id, ids.slice(i, i + UPSERT_CHUNK_SIZE)));
      }
    }
  }

  /**
   * Soft-deletes `source`'s listings not seen since `runStartedAt` (see `softDeleteMissingWhere`).
   * Call only when every search in `searchKeys` completed (non-partial, uninterrupted, no failed
   * pages or details).
   */
  async function softDeleteMissing(
    runStartedAt: Date,
    source: ListingSource,
    searchKeys: readonly string[],
  ): Promise<number> {
    if (searchKeys.length === 0) return 0;
    const result = await db
      .update(listings)
      .set({ deletedAt: sql`now()` })
      .where(softDeleteMissingWhere(runStartedAt, source, searchKeys))
      .returning({ id: listings.id });
    return result.length;
  }

  async function finishRun(
    id: number,
    outcome: { status: Exclude<ScrapeRunStatus, "running">; stats: RunStats; error?: string },
  ): Promise<void> {
    await db
      .update(scrapeRuns)
      .set({
        ...outcome.stats,
        status: outcome.status,
        error: outcome.error ?? null,
        finishedAt: sql`now()`,
      })
      .where(eq(scrapeRuns.id, id));
  }

  return { startRun, upsertListings, markSeen, softDeleteMissing, finishRun };
}

export type Persistence = ReturnType<typeof createPersistence>;
