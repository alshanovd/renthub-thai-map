/**
 * Source-agnostic scrape steps shared by the full scrape (`index.ts`) and the incremental refresh:
 * collect a source's search pages, then fetch, validate and map listing details. No CLI or
 * process-level code here (this module may run inside a Vercel function).
 */
import { errorMessage } from "./shared/next-site";
import type { ListingRow, SearchDef, SearchItem, Source, SourceStats } from "./sources/types";

/** A listing seen in one or more searches of a source during this run. */
export interface ListedItem<Item extends SearchItem = SearchItem> {
  /** The item from the first search (and page) it was seen in. */
  item: Item;
  /** Keys of every search it was seen in, in search order. */
  searches: string[];
}

export interface StepOptions {
  /** Max parallel requests of this step (the per-host limiter still applies). */
  concurrency: number;
  /** Checked before every new request; true stops picking new work (SIGINT, time budget). */
  shouldStop: () => boolean;
  log: (line: string) => void;
}

/** Runs `fn` over `items` with `concurrency` workers; stops picking new items once `shouldStop()`. */
export async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  shouldStop: () => boolean,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (!shouldStop() && next < items.length) {
      const index = next++;
      await fn(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

const tag = (fromCache: boolean) => (fromCache ? " [cache]" : "");

export interface CollectSearchesResult<Item extends SearchItem = SearchItem> {
  listed: ListedItem<Item>[];
  pages: number;
  /** Searches whose every page was fetched (safe to soft-delete against). */
  completeSearches: string[];
  /** Searches that hit an error (only with `tolerateErrors`; otherwise the error is thrown). */
  failedSearches: Array<{ key: string; error: string }>;
  interrupted: boolean;
}

/**
 * Fetches every page of `searches` (page 1 tells how many there are) and merges the items by id,
 * keeping the site's order. A failing page throws unless `tolerateErrors` is set, in which case
 * the search is reported in `failedSearches` and the items already fetched are kept.
 */
export async function collectSearches<Item extends SearchItem, Search extends SearchDef>(
  source: Source<Item, Search>,
  searches: readonly Search[],
  options: StepOptions & { tolerateErrors?: boolean },
): Promise<CollectSearchesResult<Item>> {
  const { concurrency, shouldStop, log } = options;
  const byId = new Map<string, ListedItem<Item>>();
  const result: CollectSearchesResult<Item> = {
    listed: [],
    pages: 0,
    completeSearches: [],
    failedSearches: [],
    interrupted: false,
  };
  const add = (search: Search, items: readonly Item[]) => {
    for (const item of items) {
      const existing = byId.get(item.id);
      if (!existing) byId.set(item.id, { item, searches: [search.key] });
      else if (!existing.searches.includes(search.key)) existing.searches.push(search.key);
    }
  };

  for (const search of searches) {
    if (shouldStop()) break;
    const results = new Map<number, Item[]>();
    let total = 0;
    try {
      const first = await source.fetchSearchPage(search, 1);
      result.pages++;
      total = first.totalPages;
      log(
        `[scrape] ${source.name} search ${search.key} p1/${total} (${first.items.length})${tag(first.fromCache)}`,
      );
      results.set(1, first.items);

      const rest = Array.from({ length: Math.max(0, total - 1) }, (_, i) => i + 2);
      let pageError: unknown;
      await runPool(
        rest,
        concurrency,
        () => shouldStop() || pageError !== undefined,
        async (page) => {
          try {
            const next = await source.fetchSearchPage(search, page);
            result.pages++;
            log(
              `[scrape] ${source.name} search ${search.key} p${page}/${total} (${next.items.length})${tag(next.fromCache)}`,
            );
            results.set(page, next.items);
          } catch (error) {
            pageError ??= error;
          }
        },
      );
      if (pageError !== undefined) throw pageError;
      if (results.size === Math.max(1, total)) result.completeSearches.push(search.key);
    } catch (error) {
      if (!options.tolerateErrors) throw error;
      result.failedSearches.push({ key: search.key, error: errorMessage(error) });
      log(`[scrape] ${source.name} search ${search.key} FAILED: ${errorMessage(error)}`);
    } finally {
      // Keep the site's order (page 1, 2, ...) regardless of completion order.
      for (const page of [...results.keys()].toSorted((a, b) => a - b)) {
        add(search, results.get(page) ?? []);
      }
    }
  }

  result.listed = [...byId.values()];
  result.interrupted = shouldStop();
  return result;
}

/** Max share of fetched details allowed to fail validation before the run aborts. */
export const MAX_INVALID_SHARE = 0.1;

export interface FetchListingsResult<Item extends SearchItem = SearchItem> {
  /** Mapped rows, one per listing id. */
  rows: ListingRow[];
  noLocation: ListedItem<Item>[];
  gone: ListedItem<Item>[];
  invalid: Array<{ listed: ListedItem<Item>; error: string }>;
  failed: Array<{ listed: ListedItem<Item>; error: string }>;
  /** Detail pages that loaded (valid or not) and how many of them came from the cache. */
  fetched: number;
  fromCache: number;
  interrupted: boolean;
}

/**
 * Fetches and maps the details of `listed` (each `detailKey` once; the first `limit` only).
 * Gone listings, invalid pages and transient failures are reported separately. Throws when more
 * than `MAX_INVALID_SHARE` of the fetched pages fail validation (a schema change: write nothing).
 */
export async function fetchListings<Item extends SearchItem, Search extends SearchDef>(
  source: Source<Item, Search>,
  listed: readonly ListedItem<Item>[],
  options: StepOptions & { now: Date; limit?: number },
): Promise<FetchListingsResult<Item>> {
  const { concurrency, shouldStop, log, now } = options;
  const byKey = new Map<string, ListedItem<Item>>();
  for (const entry of listed) {
    const key = source.detailKey(entry.item);
    const first = byKey.get(key);
    if (!first) byKey.set(key, entry);
    else
      log(
        `[scrape] ${source.name} WARN ids ${first.item.id} and ${entry.item.id} share ${key}; fetching it once`,
      );
  }
  const unique = [...byKey.values()];
  const targets = options.limit === undefined ? unique : unique.slice(0, options.limit);

  const out: FetchListingsResult<Item> = {
    rows: [],
    noLocation: [],
    gone: [],
    invalid: [],
    failed: [],
    fetched: 0,
    fromCache: 0,
    interrupted: false,
  };
  const rowsById = new Map<string, ListingRow>();
  let done = 0;
  await runPool(targets, concurrency, shouldStop, async (entry) => {
    const { slug } = entry.item;
    const prefix = () => `[scrape] ${source.name} detail ${++done}/${targets.length} ${slug}`;
    let result;
    try {
      result = await source.fetchListing(entry.item, { searches: entry.searches, now });
    } catch (error) {
      out.failed.push({ listed: entry, error: errorMessage(error) });
      log(`${prefix()} FAILED: ${errorMessage(error)}`);
      return;
    }
    if (result.status === "gone") {
      out.gone.push(entry);
      log(`${prefix()} GONE (${result.reason})`);
      return;
    }
    out.fetched++;
    if (result.fromCache) out.fromCache++;
    if (result.status === "invalid") {
      out.invalid.push({ listed: entry, error: result.error });
      log(`${prefix()}${tag(result.fromCache)}`);
      log(`[scrape] ${source.name} WARN invalid listing ${slug}: ${result.error}`);
      return;
    }
    log(`${prefix()}${tag(result.fromCache)}`);
    const { row } = result;
    const duplicate = rowsById.get(row.id);
    if (duplicate) {
      // Two detail pages resolved to the same listing: keep one row, merging the searches.
      log(
        `[scrape] ${source.name} WARN ${slug} resolves to already mapped listing ${row.id}; skipped`,
      );
      duplicate.sourceSearches = [
        ...new Set([...(duplicate.sourceSearches ?? []), ...entry.searches]),
      ];
      return;
    }
    rowsById.set(row.id, row);
    out.rows.push(row);
    if (result.noLocation) {
      log(`[scrape] ${source.name} WARN no location: ${slug}`);
      out.noLocation.push(entry);
    }
  });
  out.interrupted = shouldStop();

  if (out.fetched > 0 && out.invalid.length / out.fetched > MAX_INVALID_SHARE) {
    throw new Error(
      `${source.name}: ${out.invalid.length}/${out.fetched} listings failed validation (> ${MAX_INVALID_SHARE * 100}%), aborting`,
    );
  }
  return out;
}

/** `network requests 12 · cache hits 3 · …` for the run summary. */
export function formatStats(stats: SourceStats): string {
  return (
    `network requests ${stats.networkRequests} · cache hits ${stats.cacheHits} · ` +
    `build id refreshes ${stats.buildIdRefreshes} · html fallbacks ${stats.htmlFallbacks}`
  );
}
