/**
 * Database writes for the scraper (Neon over HTTP: no interactive transactions, so each
 * statement is atomic on its own).
 */
import {
  and,
  arrayContained,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  sql,
  type SQL,
} from "drizzle-orm";

import { getDb, type Db } from "@/lib/db/client";
import {
  listings,
  scrapeRuns,
  type ListingContacts,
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
/**
 * How long a listing may be absent from complete search results before it is soft-deleted.
 * propertyhub sorts results by "recently refreshed", so ads shift between pages while we page
 * through them and a few are missed on any single run. Listings whose own page says they are
 * gone are still deleted at once.
 */
export const MISSING_GRACE_MS = 36 * 60 * 60 * 1000;

/** `last_seen_at` cutoff for `softDeleteMissing`: not seen in this run nor the previous ~day. */
export const missingCutoff = (runStartedAt: Date): Date =>
  new Date(runStartedAt.getTime() - MISSING_GRACE_MS);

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

/** What the refresh needs to know about a listing already in the DB. */
export interface StoredListingState {
  /** The source's `updatedAt` as last stored (`renthub_updated_at`). */
  updatedAt: Date | null;
  deletedAt: Date | null;
  detailFetchedAt: Date;
}

/** Ids per `select … where id in (…)` and per batched update. */
export const ID_CHUNK_SIZE = 500;

const toDate = (value: Date | string | null): Date | null =>
  value === null ? null : value instanceof Date ? value : new Date(value);

/** A `scrape_runs` row that is still `running` and younger than the lock window. */
export interface RunningRun {
  id: number;
  startedAt: Date;
  kind: ScrapeRunKind;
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
    outcome: {
      status: Exclude<ScrapeRunStatus, "running">;
      stats: RunStats;
      error?: string;
      /** Overrides the `partial` flag set by `startRun` (a refresh knows it only at the end). */
      partial?: boolean;
    },
  ): Promise<void> {
    await db
      .update(scrapeRuns)
      .set({
        ...outcome.stats,
        status: outcome.status,
        error: outcome.error ?? null,
        ...(outcome.partial === undefined ? {} : { partial: outcome.partial }),
        finishedAt: sql`now()`,
      })
      .where(eq(scrapeRuns.id, id));
  }

  /**
   * Starts a run unless another one is `running` and started less than `lockMs` ago (returned as
   * `busy`). Older `running` rows are dead runs (a killed function or process) and are marked
   * `failed` with `error = 'stale'` first. The check and the insert are one statement.
   */
  async function tryStartRun(
    searches: readonly string[],
    kind: ScrapeRunKind,
    lockMs: number,
  ): Promise<{ run: StartedRun } | { busy: RunningRun }> {
    const startedAt = new Date();
    const cutoff = new Date(startedAt.getTime() - lockMs);
    await db
      .update(scrapeRuns)
      .set({ status: "failed", error: "stale", finishedAt: sql`now()` })
      .where(and(eq(scrapeRuns.status, "running"), lte(scrapeRuns.startedAt, cutoff)));
    const inserted = await db.execute<{ id: number }>(sql`
      insert into ${scrapeRuns} (status, kind, searches, partial, started_at)
      select 'running', ${kind}, ${textArray(searches)}, false, ${startedAt.toISOString()}::timestamptz
      where not exists (
        select 1 from ${scrapeRuns}
        where status = 'running' and started_at > ${cutoff.toISOString()}::timestamptz
      )
      returning id`);
    const id = inserted.rows[0]?.id;
    if (id !== undefined) return { run: { id: Number(id), startedAt } };

    const [running] = await db
      .select({ id: scrapeRuns.id, startedAt: scrapeRuns.startedAt, kind: scrapeRuns.kind })
      .from(scrapeRuns)
      .where(and(eq(scrapeRuns.status, "running"), gt(scrapeRuns.startedAt, cutoff)))
      .orderBy(desc(scrapeRuns.startedAt))
      .limit(1);
    if (!running) throw new Error("scrape_runs lock: no row inserted and no running run found");
    return { busy: running };
  }

  /** Stored state of the listings among `ids` that exist (deleted or not). */
  async function loadListingStates(
    ids: readonly string[],
  ): Promise<Map<string, StoredListingState>> {
    const states = new Map<string, StoredListingState>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += ID_CHUNK_SIZE) {
      const rows = await db
        .select({
          id: listings.id,
          updatedAt: listings.renthubUpdatedAt,
          deletedAt: listings.deletedAt,
          detailFetchedAt: listings.detailFetchedAt,
        })
        .from(listings)
        .where(inArray(listings.id, unique.slice(i, i + ID_CHUNK_SIZE)));
      for (const row of rows) {
        states.set(row.id, {
          updatedAt: toDate(row.updatedAt),
          deletedAt: toDate(row.deletedAt),
          detailFetchedAt: toDate(row.detailFetchedAt) ?? new Date(0),
        });
      }
    }
    return states;
  }

  /** Soft-deletes the active listings among `ids` (detail pages that came back gone). */
  async function softDeleteIds(ids: readonly string[]): Promise<number> {
    const unique = [...new Set(ids)];
    let deleted = 0;
    for (let i = 0; i < unique.length; i += ID_CHUNK_SIZE) {
      const result = await db
        .update(listings)
        .set({ deletedAt: sql`now()` })
        .where(
          and(isNull(listings.deletedAt), inArray(listings.id, unique.slice(i, i + ID_CHUNK_SIZE))),
        )
        .returning({ id: listings.id });
      deleted += result.length;
    }
    return deleted;
  }

  /**
   * Writes contacts that came with search results (no detail fetch), only to rows whose stored
   * contacts differ. One statement per batch; returns the number of rows changed.
   */
  async function updateContacts(
    items: ReadonlyArray<{ id: string; contacts: ListingContacts }>,
  ): Promise<number> {
    let updated = 0;
    for (let i = 0; i < items.length; i += ID_CHUNK_SIZE) {
      const batch = JSON.stringify(items.slice(i, i + ID_CHUNK_SIZE));
      const result = await db
        .update(listings)
        // Merge, don't replace: search results carry fewer fields than detail pages
        // (propertyhub search items have no WhatsApp/e-mail), so keys they lack are kept.
        .set({ contacts: sql`${listings.contacts} || v.contacts` })
        .from(sql`jsonb_to_recordset(${batch}::jsonb) as v(id text, contacts jsonb)`)
        .where(
          and(
            eq(listings.id, sql`v.id`),
            sql`${listings.contacts} || v.contacts is distinct from ${listings.contacts}`,
          ),
        )
        .returning({ id: listings.id });
      updated += result.length;
    }
    return updated;
  }

  return {
    startRun,
    tryStartRun,
    upsertListings,
    markSeen,
    loadListingStates,
    softDeleteIds,
    updateContacts,
    softDeleteMissing,
    finishRun,
  };
}

export type Persistence = ReturnType<typeof createPersistence>;
