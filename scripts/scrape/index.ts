/**
 * `pnpm scrape`: pulls every registered source's search pages and listing details (cached on
 * disk under `.cache/<source>`) into the database. Sources run in parallel (one polite limiter
 * per host). Run `pnpm scrape --help` for flags.
 */
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { getDb } from "@/lib/db/client";

import { cacheDirFor, createCache } from "./cache";
import { assignDuplicateGroups } from "./dedupe";
import { createHostLimiters, type HostLimiters } from "./http";
import {
  collectSearches,
  fetchListings,
  formatStats,
  type CollectSearchesResult,
  type FetchListingsResult,
} from "./pipeline";
import { createPersistence, missingCutoff, type Persistence, type RunStats } from "./persist";
import { describeError, formatRefreshSummary, runRefresh } from "./refresh";
import { contactsSummary } from "./shared/contacts";
import { errorMessage } from "./shared/next-site";
import { allSearchKeys, findSearch, findSource, SOURCES } from "./sources";
import type { SearchDef, SourceDefinition, SourceStats } from "./sources/types";

/** Same as the cron route's budget. */
export const DEFAULT_REFRESH_BUDGET_S = 240;

export const USAGE = `Usage: pnpm scrape [options]

Scrape Chiang Mai rental listings (search pages + listing details) from every source.

Options:
  --source <name>      Run only these sources (repeatable or comma-separated; default: all):
                       ${SOURCES.map((s) => s.name).join(", ")}
  --search <key>       Run only these searches (repeatable or comma-separated; default: all
                       searches of the selected sources): ${allSearchKeys().join(", ")}
  --limit <n>          Process only the first N listings of each source (partial run)
  --max-age <hours>    Reuse cached responses younger than this (default: 12)
  --offline            Never use the network; cache only
  --dry-run            Don't write to the database
  --concurrency <n>    Max parallel requests per site (default: 2)
  --refresh            Incremental refresh (what the daily cron runs): every search page, but
                       details only for new, changed and reappeared listings, then the oldest
                       details until the budget ends. No disk cache; every search of the
                       selected sources (only --source and --concurrency combine with it)
  --budget <seconds>   Time budget of --refresh: no request starts after it (default: ${DEFAULT_REFRESH_BUDGET_S})
  --help               Print this help
`;

/** One source and the searches of it this run covers. */
export interface SourcePlan {
  source: SourceDefinition;
  searches: SearchDef[];
}

export interface CliOptions {
  limit: number | undefined;
  maxAgeHours: number;
  offline: boolean;
  dryRun: boolean;
  concurrency: number;
  plan: SourcePlan[];
  /** `--refresh`: run `runRefresh` instead of the full scrape. */
  refresh: boolean;
  /** `--budget` of `--refresh`, in seconds. */
  budgetSeconds: number;
  help: boolean;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

function toNumber(
  flag: string,
  value: string | undefined,
  opts: { integer: boolean; min: number },
) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (
    value.trim() === "" ||
    !Number.isFinite(n) ||
    (opts.integer && !Number.isInteger(n)) ||
    n < opts.min
  ) {
    throw new UsageError(
      `--${flag} must be ${opts.integer ? "an integer" : "a number"} >= ${opts.min}, got "${value}"`,
    );
  }
  return n;
}

/** `["a,b", "c"]` → `["a", "b", "c"]`; undefined when the flag was not given. */
const listFlag = (values: string[] | undefined) =>
  values
    ?.flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);

/** Which sources and searches to run, from `--source` / `--search`. */
export function planRun(sourceNames?: readonly string[], searchKeys?: readonly string[]) {
  const sources = sourceNames
    ? sourceNames.map((name) => {
        const source = findSource(name);
        if (!source) {
          throw new UsageError(
            `unknown --source "${name}" (known: ${SOURCES.map((s) => s.name).join(", ")})`,
          );
        }
        return source;
      })
    : SOURCES;
  const unique = [...new Set(sources)];
  if (!searchKeys) return unique.map((source) => ({ source, searches: [...source.searches] }));

  for (const key of searchKeys) {
    const found = findSearch(key);
    if (!found) {
      throw new UsageError(`unknown --search "${key}" (known: ${allSearchKeys().join(", ")})`);
    }
    if (!unique.includes(found.source)) {
      throw new UsageError(
        `--search "${key}" belongs to source "${found.source.name}", which --source excludes`,
      );
    }
  }
  return unique
    .map((source) => ({
      source,
      searches: source.searches.filter((search) => searchKeys.includes(search.key)),
    }))
    .filter((plan) => plan.searches.length > 0);
}

export function parseCliArgs(argv: string[]): CliOptions {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        limit: { type: "string" },
        "max-age": { type: "string", default: "12" },
        offline: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        concurrency: { type: "string", default: "2" },
        source: { type: "string", multiple: true },
        search: { type: "string", multiple: true },
        refresh: { type: "boolean", default: false },
        budget: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    }));
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }

  const refresh = values.refresh ?? false;
  if (refresh) {
    // A refresh covers every search of a source (it soft-deletes per source) and never reads
    // the disk cache or skips writes.
    const incompatible = [
      values.search ? "--search" : "",
      values.limit !== undefined ? "--limit" : "",
      values.offline ? "--offline" : "",
      values["dry-run"] ? "--dry-run" : "",
    ].filter(Boolean);
    if (incompatible.length > 0) {
      throw new UsageError(`--refresh can't be combined with ${incompatible.join(", ")}`);
    }
  } else if (values.budget !== undefined) {
    throw new UsageError("--budget only applies to --refresh");
  }

  return {
    limit: toNumber("limit", values.limit, { integer: true, min: 1 }),
    maxAgeHours: toNumber("max-age", values["max-age"], { integer: false, min: 0 }) ?? 12,
    offline: values.offline ?? false,
    dryRun: values["dry-run"] ?? false,
    concurrency: toNumber("concurrency", values.concurrency, { integer: true, min: 1 }) ?? 2,
    plan: planRun(listFlag(values.source), listFlag(values.search)),
    refresh,
    budgetSeconds:
      toNumber("budget", values.budget, { integer: false, min: 1 }) ?? DEFAULT_REFRESH_BUDGET_S,
    help: values.help ?? false,
  };
}

/** What one source's part of the run did. */
export interface SourceOutcome {
  name: string;
  searchKeys: string[];
  collected: CollectSearchesResult;
  details: FetchListingsResult;
  upserted: number;
  softDeleted: number;
  stats: SourceStats;
}

interface RunContext {
  options: CliOptions;
  limiters: HostLimiters;
  db: Persistence | undefined;
  runStartedAt: Date;
  shouldStop: () => boolean;
  log: (line: string) => void;
}

/** Collects, fetches and persists one source. Throws on a fatal error of this source. */
export async function scrapeSource(plan: SourcePlan, ctx: RunContext): Promise<SourceOutcome> {
  const { options, db, runStartedAt, shouldStop, log } = ctx;
  const source = plan.source.create({
    cache: createCache(cacheDirFor(plan.source.name)),
    maxAgeMs: options.maxAgeHours * 60 * 60 * 1000,
    offline: options.offline,
    limiters: ctx.limiters,
    log,
  });
  const step = { concurrency: options.concurrency, shouldStop, log };
  const searchKeys = plan.searches.map((search) => search.key);

  const collected = await collectSearches(source, plan.searches, step);
  const details = await fetchListings(source, collected.listed, {
    ...step,
    now: runStartedAt,
    limit: options.limit,
  });

  let upserted = 0;
  let softDeleted = 0;
  if (db) {
    upserted = await db.upsertListings(details.rows, searchKeys);
    // Seen in a search but not upserted: keep them from being soft-deleted.
    await db.markSeen(
      [...details.invalid, ...details.failed].map(({ listed }) => ({
        id: listed.item.id,
        searches: listed.searches,
      })),
      runStartedAt,
      searchKeys,
    );
    const complete =
      options.limit === undefined &&
      !collected.interrupted &&
      !details.interrupted &&
      details.failed.length === 0 &&
      collected.completeSearches.length === searchKeys.length;
    if (complete) {
      softDeleted = await db.softDeleteMissing(
        missingCutoff(runStartedAt),
        plan.source.name,
        searchKeys,
      );
    }
  }
  return {
    name: plan.source.name,
    searchKeys,
    collected,
    details,
    upserted,
    softDeleted,
    stats: source.stats,
  };
}

export { describeError };

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m${String(seconds % 60).padStart(2, "0")}s` : `${seconds}s`;
}

/** POSTs to `REVALIDATE_URL` (if configured); failures only warn. */
async function revalidate(): Promise<void> {
  const url = process.env.REVALIDATE_URL?.trim();
  const secret = process.env.REVALIDATE_SECRET?.trim();
  if (!url || !secret) {
    console.log("[scrape] revalidate skipped (REVALIDATE_URL or REVALIDATE_SECRET not set)");
    return;
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "x-revalidate-secret": secret },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) console.log(`[scrape] revalidate: HTTP ${res.status}`);
    else console.warn(`[scrape] WARN revalidate failed: HTTP ${res.status}`);
  } catch (error) {
    console.warn(`[scrape] WARN revalidate failed: ${errorMessage(error)}`);
  }
}

const consoleLog = (line: string) => console.log(line);

/** `--refresh`: the cron's incremental refresh, run locally without the disk cache. */
async function refreshMain(options: CliOptions): Promise<number> {
  const sources = options.plan.map((plan) => plan.source);
  console.log(
    `[scrape] refresh sources=${sources.map((s) => s.name).join(",")} ` +
      `budget=${options.budgetSeconds}s concurrency=${options.concurrency}`,
  );
  const summary = await runRefresh({
    budgetMs: options.budgetSeconds * 1000,
    cache: null,
    sources,
    concurrency: options.concurrency,
    log: consoleLog,
  });
  console.log(`[scrape] refresh ${formatRefreshSummary(summary)}`);
  if (summary.status === "busy") return 1;
  for (const s of summary.sources) {
    console.log(
      `[scrape] ${s.name} — listed ${s.listed} · complete searches ${s.completeSearches.join(",") || "none"} · ` +
        `queued new ${s.queued.new} / changed ${s.queued.changed} / reappeared ${s.queued.reappeared} · ` +
        `seen ${s.seen} · contacts ${s.contactsUpdated} · details ${s.detailsFetched} · ` +
        `upserted ${s.upserted} (rolling ${s.rolling}) · no-location ${s.noLocation} · gone ${s.gone} · ` +
        `invalid ${s.invalid} · failed ${s.failed} · queue left ${s.queueLeft} · soft-deleted ${s.softDeleted}` +
        (s.error ? ` · ERROR ${s.error}` : ""),
    );
  }
  for (const problem of summary.problems) console.log(`[scrape] note: ${problem}`);
  await revalidate();
  return summary.status === "success" ? 0 : 1;
}

async function main(argv: string[]): Promise<number> {
  let options: CliOptions;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`[scrape] ${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (options.refresh) return refreshMain(options);

  const started = Date.now();
  const searchKeys = options.plan.flatMap((plan) => plan.searches.map((search) => search.key));
  const partial = options.limit !== undefined;
  console.log(
    `[scrape] sources=${options.plan.map((p) => p.source.name).join(",")} ` +
      `searches=${searchKeys.join(",")} limit=${options.limit ?? "all"} ` +
      `max-age=${options.maxAgeHours}h concurrency=${options.concurrency}` +
      `${options.offline ? " offline" : ""}${options.dryRun ? " dry-run" : ""}`,
  );

  const db = options.dryRun ? undefined : createPersistence();
  const run = db ? await db.startRun(searchKeys, partial, "full") : undefined;
  const runStartedAt = run?.startedAt ?? new Date();
  const stats: RunStats = {
    listCount: 0,
    detailCount: 0,
    upserted: 0,
    noLocation: 0,
    softDeleted: 0,
  };

  let stopping = false;
  const onSigint = () => {
    if (stopping) process.exit(130); // second Ctrl+C: hard exit
    stopping = true;
    console.log("[scrape] SIGINT: finishing in-flight requests (Ctrl+C again to force quit)");
  };
  process.on("SIGINT", onSigint);

  const ctx: RunContext = {
    options,
    limiters: createHostLimiters({ concurrency: options.concurrency }),
    db,
    runStartedAt,
    shouldStop: () => stopping,
    log: consoleLog,
  };
  let settled: PromiseSettledResult<SourceOutcome>[];
  try {
    settled = await Promise.allSettled(options.plan.map((plan) => scrapeSource(plan, ctx)));
  } finally {
    process.off("SIGINT", onSigint);
  }

  const outcomes: SourceOutcome[] = [];
  const fatal: string[] = [];
  settled.forEach((result, i) => {
    const name = options.plan[i]?.source.name ?? "?";
    if (result.status === "fulfilled") outcomes.push(result.value);
    else fatal.push(`${name}: ${describeError(result.reason)}`);
  });
  for (const outcome of outcomes) {
    stats.listCount += outcome.collected.listed.length;
    stats.detailCount += outcome.details.fetched;
    stats.upserted += outcome.upserted;
    stats.noLocation += outcome.details.noLocation.length;
    stats.softDeleted += outcome.softDeleted;
  }

  const interrupted = stopping;
  const problems = [
    interrupted ? "interrupted (SIGINT)" : "",
    ...fatal,
    ...outcomes.flatMap(({ name, details }) => [
      details.failed.length > 0
        ? `${name}: ${details.failed.length} detail(s) failed: ${details.failed.map((f) => f.listed.item.slug).join(", ")}`
        : "",
      details.invalid.length > 0
        ? `${name}: ${details.invalid.length} invalid: ${details.invalid.map((f) => f.listed.item.slug).join(", ")}`
        : "",
    ]),
  ].filter(Boolean);

  if (db && !interrupted && outcomes.length > 0) {
    try {
      const grouped = await assignDuplicateGroups(getDb());
      console.log(`[scrape] duplicate groups: ${grouped.groups} (${grouped.listings} listings)`);
    } catch (error) {
      problems.push(`duplicate groups: ${describeError(error)}`);
    }
  }

  const failedRun = interrupted || fatal.length > 0;
  if (db && run) {
    try {
      await db.finishRun(run.id, {
        status: failedRun ? "failed" : "success",
        stats,
        error: problems.length > 0 ? problems.join("; ") : undefined,
      });
    } catch (error) {
      console.error(`[scrape] could not record the run: ${describeError(error)}`);
      fatal.push(`finishRun: ${describeError(error)}`);
    }
  }
  if (db && !interrupted && outcomes.length > 0) await revalidate();

  const status = interrupted
    ? "INTERRUPTED (partial)"
    : fatal.length > 0
      ? "FAILED"
      : partial
        ? "done (partial)"
        : "done";
  console.log(
    `[scrape] ${status} in ${formatDuration(Date.now() - started)}` +
      (run ? ` · scrape_runs #${run.id}` : ""),
  );
  for (const {
    name,
    searchKeys: keys,
    collected,
    details,
    upserted,
    softDeleted,
    stats: net,
  } of outcomes) {
    const count = (key: string) => collected.listed.filter((l) => l.searches.includes(key)).length;
    console.log(
      `[scrape] ${name} — searches: ${keys.map((k) => `${k}(${count(k)})`).join(" ")} · ` +
        `details: ${details.fetched} (cache ${details.fromCache}, net ${details.fetched - details.fromCache}) · ` +
        `upserted ${db ? upserted : "skipped (dry run)"} · no-location ${details.noLocation.length} · ` +
        `soft-deleted ${softDeleted} · gone ${details.gone.length} · invalid ${details.invalid.length} · ` +
        `failed ${details.failed.length}`,
    );
    console.log(`[scrape] ${name} — ${formatStats(net)}`);
    console.log(`[scrape] ${name} — ${contactsSummary(details.rows.map((row) => row.contacts))}`);
  }
  for (const problem of problems) console.log(`[scrape] note: ${problem}`);

  if (interrupted) return 130;
  const failedDetails = outcomes.some((o) => o.details.failed.length > 0);
  return fatal.length > 0 || failedDetails ? 1 : 0;
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(`[scrape] FAILED: ${describeError(error)}`);
      process.exitCode = 1;
    },
  );
}
