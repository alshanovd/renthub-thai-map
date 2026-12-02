/**
 * renthub client: search pages and listing details through the shared Next.js site client
 * (data routes, build-ID refresh, HTML fallback, optional on-disk cache). Returns raw,
 * unvalidated `pageProps` (zod validation happens in the parsing step).
 */
import { createCache } from "../../cache";
import {
  createNextSiteClient,
  EmptyResultError,
  isRecord,
  type Fetched,
  type NextSiteOptions,
  type PageProps,
} from "../../shared/next-site";
import type { RenthubSearch } from "./searches";

export const BASE_URL = "https://www.renthub.in.th";

/** A renthub search result item (light structural read; full validation is zod's job). */
export interface RenthubSearchItem {
  id: string;
  slug: string;
  updatedAt: Date | null;
  /** renthub's `apartmentIsHotel` (only present in search results, not on detail pages). */
  isHotel: boolean | null;
}

export interface SearchPage extends Fetched {
  page: number;
  listings: RenthubSearchItem[];
  totalPages: number;
  totalCount: number;
}

/** Cache keys never contain the build ID, so a renthub redeploy keeps the cache valid. */
export function searchCacheKey(search: RenthubSearch, page: number): string {
  return `search/${search.key}/${search.zone}/page-${page}`;
}

export function listingCacheKey(slug: string): string {
  return `listing/${slug}`;
}

const toDate = (value: unknown) => {
  if (typeof value !== "string" || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** Light structural read of a search page; full validation happens later with zod. */
export function readSearchPage(pageProps: PageProps, url: string) {
  const { listings, pagination } = pageProps;
  if (!Array.isArray(listings)) throw new Error(`${url}: pageProps.listings is not an array`);
  if (!isRecord(pagination)) throw new Error(`${url}: pageProps.pagination is missing`);
  const totalPages = Number(pagination.totalPages);
  const totalCount = Number(pagination.totalCount);
  return {
    listings: listings.map((item: unknown, index): RenthubSearchItem => {
      if (!isRecord(item) || item.id == null || typeof item.slug !== "string") {
        throw new Error(`${url}: listing #${index} has no id/slug`);
      }
      return {
        id: String(item.id),
        slug: item.slug,
        updatedAt: toDate(item.updatedAt),
        isHotel: typeof item.apartmentIsHotel === "boolean" ? item.apartmentIsHotel : null,
      };
    }),
    totalPages: Number.isFinite(totalPages) ? totalPages : 0,
    totalCount: Number.isFinite(totalCount) ? totalCount : 0,
  };
}

/** Throws unless a search page has listings when it should (never a silent `[]`). */
export function assertSearchPageNotEmpty(page: number, pageProps: PageProps, url: string): void {
  const { listings, totalPages } = readSearchPage(pageProps, url);
  if (listings.length > 0) return;
  if (page === 1) throw new EmptyResultError(url, "page 1 returned 0 listings");
  if (page <= totalPages) {
    throw new EmptyResultError(url, `page ${page} of ${totalPages} returned 0 listings`);
  }
}

export type RenthubClientOptions = Omit<NextSiteOptions, "baseUrl" | "cache"> & {
  /** Defaults to the on-disk cache in `.cache/renthub`; `null` disables caching. */
  cache?: NextSiteOptions["cache"];
};

export function createRenthubClient(options: RenthubClientOptions = {}) {
  const site = createNextSiteClient({
    ...options,
    baseUrl: BASE_URL,
    cache: options.cache === undefined ? createCache() : options.cache,
  });

  async function getSearchPage(search: RenthubSearch, page: number): Promise<SearchPage> {
    const extra = new URLSearchParams(search.query ?? {}).toString();
    const withExtra = (query: string) => (extra ? `${query}&${extra}` : query);
    const fetched = await site.obtain(
      searchCacheKey(search, page),
      `${search.rentalPath}/${search.zone}`,
      {
        dataQuery: withExtra(`id=${encodeURIComponent(search.zone)}&page=${page}`),
        htmlQuery: withExtra(`page=${page}`),
        validate: (pageProps, url) => assertSearchPageNotEmpty(page, pageProps, url),
      },
    );
    return { ...fetched, page, ...readSearchPage(fetched.pageProps, fetched.url) };
  }

  async function getListingDetail(slug: string): Promise<Fetched> {
    const encoded = encodeURIComponent(slug);
    return site.obtain(listingCacheKey(slug), encoded, {
      dataQuery: `id=${encoded}`,
      htmlQuery: "",
      validate: (pageProps, url) => {
        if (!isRecord(pageProps.listing)) throw new Error(`${url}: pageProps.listing is missing`);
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

export type RenthubClient = ReturnType<typeof createRenthubClient>;
