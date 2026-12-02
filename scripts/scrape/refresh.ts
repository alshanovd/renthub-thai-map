/**
 * Incremental refresh (daily Vercel cron, or `pnpm scrape --refresh`): every search page of every
 * source, but detail pages only for listings that are new, changed or reappeared, then a rolling
 * re-fetch of the oldest details while the time budget lasts. Source-agnostic: it drives
 * whatever `SOURCES` holds through the `Source` interface.
 *
 * Runs inside a Vercel function: no CLI, `process` handlers or disk-cache assumptions here or in
 * anything it imports (`cache` may be null).
 */
import { getDb, type Db } from "@/lib/db/client";

import type { ResponseCache } from "./cache";
import { assignDuplicateGroups, type DuplicateGroupsResult } from "./dedupe";
import { createHostLimiters } from "./http";
import {
  createPersistence,
  missingCutoff,
  type Persistence,
  type StoredListingState,
} from "./persist";
import { collectSearches, fetchListings, type ListedItem } from "./pipeline";
import { errorMessage } from "./shared/next-site";
import { SOURCES } from "./sources";
import type { SearchItem, SourceDefinition } from "./sources/types";

/** A `running` run younger than this blocks a new refresh; an older one is treated as dead. */
export const LOCK_MS = 15 * 60 * 1000;
/** The rolling re-fetch skips details fetched more recently than this (the cron runs daily). */
export const ROLLING_MIN_AGE_MS = 20 * 60 * 60 * 1000;

/**
 * Error text for logs, summaries and `scrape_runs.error`. Drizzle query errors embed the full SQL
 * and every parameter (row data, contacts); keep only the database's own message and the start
 * of the statement.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error && error.message.startsWith("Failed query:")) {
    const statement = error.message.slice("Failed query: ".length, 60).trim();
    const cause = error.cause instanceof Error ? error.cause.message : "unknown cause";
    return `database error: ${cause} (in: ${statement}…)`;
  }
  return errorMessage(error);
}

export interface RefreshOptions {
  /** No new request starts once this much time has passed since the call. */
  budgetMs: number;
  /** Raw response cache (written, never read: max age 0); `null` on Vercel. */
  cache: ResponseCache | null;
  /** Default: every registered source. */
  sources?: readonly SourceDefinition[];
  /** Default: `getDb()`. */
  db?: Db;
  /** Parallel requests per source (the per-host limiter still applies). Default 2. */
  concurrency?: number;
  log?: (line: string) => void;
  /** Clock for the budget (tests). */
  now?: () => number;
}

/** Per-source part of the summary. */
export interface SourceRefreshSummary {
  name: string;
  /** Searches whose every page loaded. */
  completeSearches: string[];
  failedSearches: Array<{ key: string; error: string }>;
  /** Distinct listings seen in the searches. */
  listed: number;
  queued: { new: number; changed: number; reappeared: number };
  /** Seen listings already in the DB, bumped without a detail fetch. */
  seen: number;
  /** Rows whose contacts changed from search-result contacts (propertyhub). */
  contactsUpdated: number;
  /** Detail pages that loaded (valid or not). */
  detailsFetched: number;
  upserted: number;
  /** Upserted rows that came from the rolling re-fetch (not from the change queue). */
  rolling: number;
  noLocation: number;
  gone: number;
  invalid: number;
  failed: number;
  /** Change-queue entries not fetched (budget ran out, or a transient failure). */
  queueLeft: number;
  /** Gone details plus listings missing from every search of the source. */
  softDeleted: number;
  /** Set when this source failed as a whole (nothing after the failing step was written). */
  error?: string;
}

export type RefreshSummary =
  | { status: "busy"; runningRunId: number; runningSince: string }
  | {
      status: "success" | "failed";
      runId: number;
      partial: boolean;
      durationMs: number;
      /** Something visible changed (rows written, deleted or undeleted, contacts). */
      changed: boolean;
      listed: number;
      detailsFetched: number;
      upserted: number;
      rolling: number;
      softDeleted: number;
      contactsUpdated: number;
      queueLeft: number;
      duplicateGroups: DuplicateGroupsResult | null;
      sources: SourceRefreshSummary[];
      problems: string[];
    };

/** Why a seen listing goes into the detail queue. */
export type QueueReason = "new" | "changed" | "reappeared";

export interface RefreshPlan<Item extends SearchItem = SearchItem> {
  /** Detail queue: new first, then changed, then reappeared; the site's order within each. */
  queue: Array<ListedItem<Item> & { reason: QueueReason }>;
  /** In the DB, not queued: bumped without a detail fetch. */
  unchanged: ListedItem<Item>[];
  /** Active unchanged listings whose detail is old enough, oldest `detail_fetched_at` first. */
  rolling: ListedItem<Item>[];
}

/**
 * Decides which seen listings need a detail fetch. `updatedAt` is compared only when both sides
 * are known; an unknown side never triggers a refetch (only a new id does).
 */
export function planRefresh<Item extends SearchItem>(
  listed: readonly ListedItem<Item>[],
  stored: ReadonlyMap<string, StoredListingState>,
  rollingBefore: Date,
): RefreshPlan<Item> {
  const byReason: Record<QueueReason, Array<ListedItem<Item> & { reason: QueueReason }>> = {
    new: [],
    changed: [],
    reappeared: [],
  };
  const unchanged: ListedItem<Item>[] = [];
  for (const entry of listed) {
    const state = stored.get(entry.item.id);
    const { updatedAt } = entry.item;
    if (!state) byReason.new.push({ ...entry, reason: "new" });
    else if (updatedAt && state.updatedAt && updatedAt.getTime() > state.updatedAt.getTime())
      byReason.changed.push({ ...entry, reason: "changed" });
    else if (state.deletedAt) byReason.reappeared.push({ ...entry, reason: "reappeared" });
    else unchanged.push(entry);
  }
  const fetchedAt = (entry: ListedItem<Item>) =>
    stored.get(entry.item.id)?.detailFetchedAt.getTime() ?? 0;
  const rolling = unchanged
    .filter((entry) => fetchedAt(entry) < rollingBefore.getTime())
    .toSorted((a, b) => fetchedAt(a) - fetchedAt(b));
  return {
    queue: [...byReason.new, ...byReason.changed, ...byReason.reappeared],
    unchanged,
    rolling,
  };
}

const emptySourceSummary = (name: string): SourceRefreshSummary => ({
  name,
  completeSearches: [],
  failedSearches: [],
  listed: 0,
  queued: { new: 0, changed: 0, reappeared: 0 },
  seen: 0,
  contactsUpdated: 0,
  detailsFetched: 0,
  upserted: 0,
  rolling: 0,
  noLocation: 0,
  gone: 0,
  invalid: 0,
  failed: 0,
  queueLeft: 0,
  softDeleted: 0,
});

const seen = (entries: readonly ListedItem[]) =>
  entries.map(({ item, searches }) => ({ id: item.id, searches }));

interface SourceContext {
  persistence: Persistence;
  runStartedAt: Date;
  concurrency: number;
  shouldStop: () => boolean;
  log: (line: string) => void;
  cache: ResponseCache | null;
  limiters: ReturnType<typeof createHostLimiters>;
}

/** Refreshes one source. Fills `out` as it goes, so a failure still reports what was done. */
async function refreshSource(
  definition: SourceDefinition,
  ctx: SourceContext,
  out: SourceRefreshSummary,
): Promise<void> {
  const { persistence, runStartedAt, shouldStop, log } = ctx;
  const source = definition.create({
    cache: ctx.cache,
    maxAgeMs: 0,
    offline: false,
    limiters: ctx.limiters,
    log,
  });
  const keys = definition.searches.map((search) => search.key);
  const step = { concurrency: ctx.concurrency, shouldStop, log };

  // 1. Every search page (page 1 first, then the rest).
  const collected = await collectSearches(source, source.searches, {
    ...step,
    tolerateErrors: true,
  });
  out.completeSearches = collected.completeSearches;
  out.failedSearches = collected.failedSearches;
  out.listed = collected.listed.length;
  for (const key of keys) {
    if (!collected.completeSearches.includes(key) && !out.failedSearches.some((f) => f.key === key))
      out.failedSearches.push({ key, error: "not finished (time budget)" });
  }

  // 2. Compare with the DB.
  const stored = await persistence.loadListingStates(collected.listed.map((l) => l.item.id));
  const plan = planRefresh(
    collected.listed,
    stored,
    new Date(runStartedAt.getTime() - ROLLING_MIN_AGE_MS),
  );
  for (const entry of plan.queue) out.queued[entry.reason]++;

  // 3. Seen without a detail fetch: bump last_seen_at / source_searches. Queued rows already in
  //    the DB are bumped too (without undeleting), so a budget cut-off or a failed detail never
  //    makes them look missing; their upsert overwrites this.
  await persistence.markSeen(seen(plan.unchanged), runStartedAt, keys, { undelete: true });
  await persistence.markSeen(
    seen(plan.queue.filter((entry) => entry.reason !== "new")),
    runStartedAt,
    keys,
  );
  out.seen = plan.unchanged.length;

  // 4. Contacts that came with the search results (no detail fetch needed).
  const withContacts = collected.listed.flatMap(({ item }) =>
    item.contacts && stored.has(item.id) ? [{ id: item.id, contacts: item.contacts }] : [],
  );
  out.contactsUpdated = await persistence.updateContacts(withContacts);

  // 5. Details: the change queue, then the rolling re-fetch, until the budget ends. Outcomes are
  //    tracked per detail key (two ids may share one detail page, fetched once).
  const queueKeys = new Set(plan.queue.map((entry) => source.detailKey(entry.item)));
  const rollingKeys = new Set(
    plan.rolling.map((entry) => source.detailKey(entry.item)).filter((key) => !queueKeys.has(key)),
  );
  const settledKeys = new Set<string>();
  let rollingOk = 0;
  const tracked: typeof source = {
    name: source.name,
    searches: source.searches,
    stats: source.stats,
    fetchSearchPage: (search, page) => source.fetchSearchPage(search, page),
    detailKey: (item) => source.detailKey(item),
    async fetchListing(item, context) {
      const result = await source.fetchListing(item, context);
      const key = source.detailKey(item);
      settledKeys.add(key);
      if (result.status === "ok" && rollingKeys.has(key)) rollingOk++;
      return result;
    },
  };
  const details = await fetchListings(tracked, [...plan.queue, ...plan.rolling], {
    ...step,
    now: runStartedAt,
  });
  out.detailsFetched = details.fetched;
  out.noLocation = details.noLocation.length;
  out.gone = details.gone.length;
  out.invalid = details.invalid.length;
  out.failed = details.failed.length;
  out.upserted = await persistence.upsertListings(details.rows, keys);
  out.rolling = rollingOk;
  out.queueLeft = plan.queue.filter(
    (entry) => !settledKeys.has(source.detailKey(entry.item)),
  ).length;
  out.softDeleted = await persistence.softDeleteIds(details.gone.map((entry) => entry.item.id));

  // 6. Missing listings, only when every search of this source completed.
  if (keys.every((key) => collected.completeSearches.includes(key))) {
    out.softDeleted += await persistence.softDeleteMissing(
      missingCutoff(runStartedAt),
      definition.name,
      keys,
    );
  }
}

/** One incremental refresh of every source. Never throws after the run row exists. */
export async function runRefresh(options: RefreshOptions): Promise<RefreshSummary> {
  const now = options.now ?? Date.now;
  const started = now();
  const log = options.log ?? (() => {});
  const sources = options.sources ?? SOURCES;
  const db = options.db ?? getDb();
  const persistence = createPersistence(db);
  const allKeys = sources.flatMap((source) => source.searches.map((search) => search.key));

  const lock = await persistence.tryStartRun(allKeys, "refresh", LOCK_MS);
  if ("busy" in lock) {
    log(`[refresh] busy: scrape_runs #${lock.busy.id} (${lock.busy.kind}) is still running`);
    return {
      status: "busy",
      runningRunId: lock.busy.id,
      runningSince: lock.busy.startedAt.toISOString(),
    };
  }
  const { run } = lock;
  const deadline = started + options.budgetMs;
  const shouldStop = () => now() >= deadline;
  log(
    `[refresh] scrape_runs #${run.id} · sources ${sources.map((s) => s.name).join(",")} · ` +
      `budget ${Math.round(options.budgetMs / 1000)}s`,
  );

  const ctx: SourceContext = {
    persistence,
    runStartedAt: run.startedAt,
    concurrency: options.concurrency ?? 2,
    shouldStop,
    log,
    cache: options.cache,
    limiters: createHostLimiters({ concurrency: options.concurrency ?? 2 }),
  };
  const summaries = sources.map((source) => emptySourceSummary(source.name));
  const problems: string[] = [];
  const settled = await Promise.allSettled(
    sources.map((source, i) => refreshSource(source, ctx, summaries[i]!)),
  );
  settled.forEach((result, i) => {
    if (result.status === "rejected") {
      const summary = summaries[i]!;
      summary.error = describeError(result.reason);
      problems.push(`${summary.name}: ${summary.error}`);
    }
  });

  let duplicateGroups: DuplicateGroupsResult | null = null;
  try {
    duplicateGroups = await assignDuplicateGroups(db);
  } catch (error) {
    problems.push(`duplicate groups: ${describeError(error)}`);
  }

  const sum = (pick: (s: SourceRefreshSummary) => number) =>
    summaries.reduce((total, s) => total + pick(s), 0);
  const listed = sum((s) => s.listed);
  const queueLeft = sum((s) => s.queueLeft);
  const incomplete = summaries.some((s) => s.failedSearches.length > 0);
  const failedSources = summaries.filter((s) => s.error !== undefined);
  for (const s of summaries) {
    for (const f of s.failedSearches) problems.push(`${s.name} search ${f.key}: ${f.error}`);
  }
  if (queueLeft > 0) problems.push(`queue left: ${queueLeft}`);
  // Nothing seen at all is a failure, not an empty site (and must not move "Updated").
  if (listed === 0 && failedSources.length === 0) problems.push("no listings seen");
  const status = failedSources.length > 0 || listed === 0 ? "failed" : "success";
  const partial = queueLeft > 0 || incomplete;

  const totals = {
    listCount: listed,
    detailCount: sum((s) => s.detailsFetched),
    upserted: sum((s) => s.upserted),
    noLocation: sum((s) => s.noLocation),
    softDeleted: sum((s) => s.softDeleted),
  };
  try {
    await persistence.finishRun(run.id, {
      status,
      stats: totals,
      partial,
      error: problems.length > 0 ? problems.join("; ") : undefined,
    });
  } catch (error) {
    problems.push(`finishRun: ${describeError(error)}`);
  }

  const contactsUpdated = sum((s) => s.contactsUpdated);
  const reappeared = sum((s) => s.queued.reappeared);
  return {
    status,
    runId: run.id,
    partial,
    durationMs: now() - started,
    changed: totals.upserted > 0 || totals.softDeleted > 0 || contactsUpdated > 0 || reappeared > 0,
    listed,
    detailsFetched: totals.detailCount,
    upserted: totals.upserted,
    rolling: sum((s) => s.rolling),
    softDeleted: totals.softDeleted,
    contactsUpdated,
    queueLeft,
    duplicateGroups,
    sources: summaries,
    problems,
  };
}

/** One-line summary for logs: `success · listed 812 · upserted 40 (rolling 31) · …`. */
export function formatRefreshSummary(summary: RefreshSummary): string {
  if (summary.status === "busy") {
    return `busy (scrape_runs #${summary.runningRunId} running since ${summary.runningSince})`;
  }
  const groups = summary.duplicateGroups
    ? `${summary.duplicateGroups.groups} (${summary.duplicateGroups.listings} listings)`
    : "error";
  return (
    `${summary.status}${summary.partial ? " (partial)" : ""} · scrape_runs #${summary.runId} · ` +
    `${Math.round(summary.durationMs / 1000)}s · listed ${summary.listed} · ` +
    `details ${summary.detailsFetched} · upserted ${summary.upserted} (rolling ${summary.rolling}) · ` +
    `soft-deleted ${summary.softDeleted} · contacts ${summary.contactsUpdated} · ` +
    `queue left ${summary.queueLeft} · duplicate groups ${groups}`
  );
}
