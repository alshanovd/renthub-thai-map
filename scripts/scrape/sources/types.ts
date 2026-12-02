/**
 * The contract every scraped site implements. The full scrape (`index.ts` via `pipeline.ts`) and
 * the incremental refresh drive any source through it without knowing the site.
 */
import type { ListingContacts, ListingSource, NewListing } from "@/lib/db/schema";

import type { ResponseCache } from "../cache";
import type { HostLimiters, Limiter, Sleep } from "../http";
import type { NextSiteStats } from "../shared/next-site";

/** One search of a source. `key` is unique across all sources (`--search <key>`). */
export interface SearchDef {
  readonly key: string;
  /** Human-readable name for logs. */
  readonly label: string;
}

/** A listing as seen in a search result. Sources may extend it with hints for `fetchListing`. */
export interface SearchItem {
  /** The DB id (`listings.id`): renthub's id as is, propertyhub's as `ph-<id>`. */
  id: string;
  slug: string;
  /** The source's `updatedAt` from the search result (compared with `renthub_updated_at`). */
  updatedAt: Date | null;
  /**
   * Owner contacts when the search result carries them (propertyhub), so a refresh can update
   * `listings.contacts` without fetching the detail page.
   */
  contacts?: ListingContacts;
}

export interface SearchPageResult<Item extends SearchItem = SearchItem> {
  items: Item[];
  /** Total pages of this search (from any page; 0 when unknown). */
  totalPages: number;
  totalCount: number;
  fromCache: boolean;
}

/** A row ready to upsert: validated, mapped and redacted, `source` set. */
export type ListingRow = NewListing & { id: string };

export interface FetchListingContext {
  /** Keys of the searches the listing was seen in during this run (→ `source_searches`). */
  searches: readonly string[];
  /** The run's start time (→ `first_seen_at` / `last_seen_at`). */
  now: Date;
}

export type ListingResult =
  | { status: "ok"; row: ListingRow; noLocation: boolean; fromCache: boolean }
  /** The detail page is gone (redirect, 404/notFound, offline listing): soft-delete it. */
  | { status: "gone"; reason: string }
  /** The page loaded but failed validation (counts toward the 10% abort). */
  | { status: "invalid"; error: string; fromCache: boolean };

export type SourceStats = NextSiteStats;

export interface Source<
  Item extends SearchItem = SearchItem,
  Search extends SearchDef = SearchDef,
> {
  readonly name: ListingSource;
  readonly searches: readonly Search[];
  /** Network/cache counters for the run summary. */
  readonly stats: SourceStats;
  /**
   * One page (1-based) of a search. Throws on transient errors and on an unexpectedly empty
   * page; a page past the end returns no items.
   */
  fetchSearchPage(search: Search, page: number): Promise<SearchPageResult<Item>>;
  /**
   * Items with the same key are fetched once (renthub: the slug, since renthub sometimes lists
   * two ids under one slug that resolves to only one of them; propertyhub: the id).
   */
  detailKey(item: Item): string;
  /** Fetches, validates and maps one listing. Throws on transient (network) errors. */
  fetchListing(item: Item, context: FetchListingContext): Promise<ListingResult>;
}

export interface SourceOptions {
  /** Raw response cache; `null` = no disk cache (Vercel functions). */
  cache: ResponseCache | null;
  /** Reuse cached responses younger than this. */
  maxAgeMs: number;
  /** Cache only; never touch the network. */
  offline: boolean;
  /** Shared per-host limiters (so two sources fetch in parallel, each politely). */
  limiters?: HostLimiters;
  /** A fixed limiter (tests). */
  limiter?: Limiter;
  sleep?: Sleep;
  log: (line: string) => void;
}

/** A registered source: its static search list plus a factory. */
export interface SourceDefinition<Search extends SearchDef = SearchDef> {
  readonly name: ListingSource;
  readonly searches: readonly Search[];
  create(options: SourceOptions): Source<SearchItem, Search>;
}
