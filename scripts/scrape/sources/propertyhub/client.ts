/**
 * propertyhub client: search pages and listing details through the shared Next.js site client
 * (data routes, build-ID refresh, HTML fallback, optional on-disk cache). Returns raw,
 * unvalidated `pageProps` (zod validation happens in the parsing step).
 *
 * Search pages are paged by path (`/en/condo-for-rent/chiang-mai/2`). The data route of every
 * search returns `pageProps.{resultListings, pagination}`; the HTML condo page is served by a
 * different app and has `pageProps.listings.{listings, pagination}` (read too, for the fallback).
 */
import type { ListingContacts } from "@/lib/db/schema";
import { PROPERTYHUB_ID_PREFIX } from "@/lib/db/sources";
import { SITE_BASES } from "@/lib/images";

import { cacheDirFor, createCache } from "../../cache";
import { normalizeContacts, RawContactsSchema } from "../../shared/contacts";
import { toDate } from "../../shared/normalize";
import {
  createNextSiteClient,
  EmptyResultError,
  isRecord,
  ListingGoneError,
  type Fetched,
  type NextSiteOptions,
  type PageProps,
} from "../../shared/next-site";
import type { SearchItem } from "../types";
import { searchPagePath, type PropertyhubSearch } from "./searches";

export const BASE_URL = SITE_BASES.propertyhub;

/** A propertyhub search result item (light structural read). */
export interface PropertyhubSearchItem extends SearchItem {
  /** propertyhub's own id (`id` is `ph-<rawId>`). */
  rawId: string;
  /** Owner contacts from the search item (lets a refresh update contacts without the detail). */
  contacts?: ListingContacts;
}

export interface SearchPage extends Fetched {
  page: number;
  listings: PropertyhubSearchItem[];
  totalPages: number;
  totalCount: number;
}

/** Cache keys never contain the build ID, so a propertyhub redeploy keeps the cache valid. */
export function searchCacheKey(search: PropertyhubSearch, page: number): string {
  return `search/${search.key}/page-${page}`;
}

export function listingCacheKey(rawId: string): string {
  return `listing/${rawId}`;
}

/** `<slug>---<id>`: the path segment of a listing page. */
export const listingPathSegment = (slug: string, rawId: string) => `${slug}---${rawId}`;

/** The items and pagination of a search page, whichever of the two page shapes it has. */
function searchPayload(pageProps: PageProps, url: string) {
  if (Array.isArray(pageProps.resultListings)) {
    return { items: pageProps.resultListings as unknown[], pagination: pageProps.pagination };
  }
  const nested = pageProps.listings;
  if (isRecord(nested) && Array.isArray(nested.listings)) {
    return { items: nested.listings as unknown[], pagination: nested.pagination };
  }
  throw new Error(`${url}: no resultListings / listings.listings in pageProps`);
}

const finiteOrZero = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/** Light structural read of a search page; full validation happens later with zod. */
export function readSearchPage(pageProps: PageProps, url: string) {
  const { items, pagination } = searchPayload(pageProps, url);
  if (!isRecord(pagination)) throw new Error(`${url}: pagination is missing`);
  return {
    page: finiteOrZero(pagination.page),
    listings: items.map((item, index): PropertyhubSearchItem => {
      if (!isRecord(item) || item.id == null || typeof item.slug !== "string") {
        throw new Error(`${url}: listing #${index} has no id/slug`);
      }
      const rawId = String(item.id);
      const contacts =
        "contactInformation" in item
          ? normalizeContacts(RawContactsSchema.parse(item.contactInformation))
          : undefined;
      return {
        id: PROPERTYHUB_ID_PREFIX + rawId,
        rawId,
        slug: item.slug,
        updatedAt: toDate(typeof item.updatedAt === "string" ? item.updatedAt : null),
        ...(contacts ? { contacts } : {}),
      };
    }),
    totalPages: finiteOrZero(pagination.totalPages),
    totalCount: finiteOrZero(pagination.totalCount),
  };
}

/**
 * Throws unless a search page is the requested page (the data route used to ignore `?page=`
 * and serve page 1) and has listings when it should (never a silent `[]`).
 */
export function assertSearchPage(page: number, pageProps: PageProps, url: string): void {
  const read = readSearchPage(pageProps, url);
  if (read.page !== page) {
    throw new Error(`${url}: asked for page ${page}, got page ${read.page}`);
  }
  if (read.listings.length > 0) return;
  if (page === 1) throw new EmptyResultError(url, "page 1 returned 0 listings");
  if (page <= read.totalPages) {
    throw new EmptyResultError(url, `page ${page} of ${read.totalPages} returned 0 listings`);
  }
}

/**
 * Why a detail page means "this listing is gone", or null when it is fine: propertyhub answers
 * an unknown id with a different listing, and keeps offline listings reachable.
 */
export function detailGoneReason(pageProps: PageProps, rawId: string): string | null {
  const listing = pageProps.listing;
  if (!isRecord(listing)) return null;
  if (String(listing.id) !== rawId) return `got listing ${String(listing.id)} instead`;
  const status = listing.displayStatus;
  if (typeof status === "string" && status !== "ONLINE") return `displayStatus ${status}`;
  return null;
}

export type PropertyhubClientOptions = Omit<NextSiteOptions, "baseUrl" | "cache"> & {
  /** Defaults to the on-disk cache in `.cache/propertyhub`; `null` disables caching. */
  cache?: NextSiteOptions["cache"];
};

export function createPropertyhubClient(options: PropertyhubClientOptions = {}) {
  const site = createNextSiteClient({
    ...options,
    baseUrl: BASE_URL,
    cache: options.cache === undefined ? createCache(cacheDirFor("propertyhub")) : options.cache,
  });

  async function getSearchPage(search: PropertyhubSearch, page: number): Promise<SearchPage> {
    const fetched = await site.obtain(searchCacheKey(search, page), searchPagePath(search, page), {
      dataQuery: "",
      htmlQuery: "",
      validate: (pageProps, url) => assertSearchPage(page, pageProps, url),
    });
    const { page: _page, ...read } = readSearchPage(fetched.pageProps, fetched.url);
    return { ...fetched, page, ...read };
  }

  /** Throws `ListingGoneError` for removed, offline or redirected listings. */
  async function getListingDetail(slug: string, rawId: string): Promise<Fetched> {
    const segment = encodeURIComponent(listingPathSegment(slug, rawId));
    return site.obtain(listingCacheKey(rawId), `listings/${segment}`, {
      dataQuery: "",
      htmlQuery: "",
      validate: (pageProps, url) => {
        if (!isRecord(pageProps.listing)) throw new Error(`${url}: pageProps.listing is missing`);
        const gone = detailGoneReason(pageProps, rawId);
        if (gone) throw new ListingGoneError(url, gone);
      },
    });
  }

  return {
    getBuildId: site.getBuildId,
    refreshBuildId: site.refreshBuildId,
    getSearchPage,
    getListingDetail,
    stats: site.stats,
  };
}

export type PropertyhubClient = ReturnType<typeof createPropertyhubClient>;
