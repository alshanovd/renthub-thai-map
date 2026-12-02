/**
 * Generic client for a Next.js pages-router site (renthub, propertyhub): reads `pageProps` from
 * the data routes (`/_next/data/<buildId>/<locale>/<path>.json`) with an optional on-disk cache,
 * a build-ID refresh on 404 and an HTML `__NEXT_DATA__` fallback. Returns raw, unvalidated
 * `pageProps` with every `contactInformation` key removed (zod validation happens later).
 */
import type { ResponseCache } from "../cache";
import {
  createHostLimiters,
  fetchJson,
  fetchText,
  HttpError,
  type FetchOptions,
  type HostLimiters,
  type Limiter,
  type Sleep,
} from "../http";

export type PageProps = Record<string, unknown>;

export interface Fetched {
  pageProps: PageProps;
  fromCache: boolean;
  /** The URL the data came from (data route, HTML page, or the cached entry's URL). */
  url: string;
  /** ISO time the data was fetched from the site (the cache entry's time for cache hits). */
  fetchedAt?: string;
}

/** No usable data in the cache while running `--offline`. */
export class OfflineCacheMissError extends Error {
  constructor(readonly cacheKey: string) {
    super(`offline: no cached response for ${cacheKey}`);
    this.name = "OfflineCacheMissError";
  }
}

/** A search page that should have listings came back empty. */
export class EmptyResultError extends Error {
  constructor(
    readonly url: string,
    reason: string,
  ) {
    super(`empty search result at ${url}: ${reason}`);
    this.name = "EmptyResultError";
  }
}

/** The site redirected (or said `notFound`) instead of returning the page: a removed listing. */
export class ListingGoneError extends Error {
  constructor(
    readonly url: string,
    readonly redirect: string,
  ) {
    super(`${url} redirects to ${redirect} (listing removed?)`);
    this.name = "ListingGoneError";
  }
}

const BUILD_ID_RE = /"buildId"\s*:\s*"([^"]+)"/;
const NEXT_DATA_RE = /<script[^>]*\bid="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/;

export function extractBuildId(html: string): string {
  const match = BUILD_ID_RE.exec(html);
  if (!match?.[1]) throw new Error("buildId not found in the page HTML");
  return match[1];
}

/** Returns `props.pageProps` from the page's `<script id="__NEXT_DATA__">`. */
export function extractNextDataPageProps(html: string): PageProps {
  const match = NEXT_DATA_RE.exec(html);
  if (!match?.[1]) throw new Error("__NEXT_DATA__ script not found");
  const data = JSON.parse(match[1]) as { props?: { pageProps?: unknown } };
  const pageProps = data.props?.pageProps;
  if (!isRecord(pageProps)) throw new Error("__NEXT_DATA__ has no props.pageProps");
  return pageProps;
}

/** Removes every `contactInformation` key (owners' personal data is never stored). */
export function stripContactInformation<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripContactInformation) as T;
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key !== "contactInformation") out[key] = stripContactInformation(child);
  }
  return out as T;
}

export interface NextSiteStats {
  networkRequests: number;
  cacheHits: number;
  buildIdRefreshes: number;
  htmlFallbacks: number;
}

export interface NextSiteOptions {
  /** e.g. `https://www.renthub.in.th` (no trailing slash). */
  baseUrl: string;
  /** Locale prefix of every path (default `en`). */
  locale?: string;
  /** Raw response cache; `null` disables caching (e.g. inside a Vercel function). */
  cache: ResponseCache | null;
  /** Reuse cached responses younger than this. */
  maxAgeMs?: number;
  /** Cache only; never touch the network. */
  offline?: boolean;
  /** A fixed limiter (tests); otherwise `limiters` (one limiter per host). */
  limiter?: Limiter;
  limiters?: HostLimiters;
  /** Concurrency of the per-host limiters created when neither `limiter` nor `limiters` is given. */
  concurrency?: number;
  sleep?: Sleep;
  log?: (line: string) => void;
}

export interface ObtainOptions {
  /** Query string of the data route (without `?`). */
  dataQuery: string;
  /** Query string of the HTML fallback page (without `?`; may be empty). */
  htmlQuery: string;
  /** Throws to reject a response; rejected responses are not cached. */
  validate?: (pageProps: PageProps, url: string) => void;
}

export function createNextSiteClient(options: NextSiteOptions) {
  const {
    baseUrl,
    locale = "en",
    cache,
    maxAgeMs = 12 * 60 * 60 * 1000,
    offline = false,
    sleep,
    log = () => {},
  } = options;
  const fetchOptions: FetchOptions = {
    limiter: options.limiter,
    limiters:
      options.limiters ??
      (options.limiter
        ? undefined
        : createHostLimiters({ concurrency: options.concurrency, sleep })),
    sleep,
  };
  const stats: NextSiteStats = {
    networkRequests: 0,
    cacheHits: 0,
    buildIdRefreshes: 0,
    htmlFallbacks: 0,
  };

  const getJson = (url: string) => {
    stats.networkRequests++;
    return fetchJson<unknown>(url, fetchOptions);
  };
  const getText = (url: string) => {
    stats.networkRequests++;
    return fetchText(url, fetchOptions);
  };

  let buildId: Promise<string> | undefined;
  let refreshing: Promise<string> | undefined;

  const loadBuildId = async () => {
    if (offline) throw new Error(`offline: cannot fetch the build ID of ${baseUrl}`);
    const { body } = await getText(`${baseUrl}/${locale}`);
    return extractBuildId(body);
  };

  async function getBuildId(): Promise<string> {
    buildId ??= loadBuildId();
    try {
      return await buildId;
    } catch (error) {
      buildId = undefined;
      throw error;
    }
  }

  /** Re-reads the build ID. Concurrent callers holding the same stale ID share one request. */
  async function refreshBuildId(stale?: string): Promise<string> {
    if (stale !== undefined && buildId) {
      const current = await buildId.catch(() => undefined);
      if (current && current !== stale) return current;
    }
    refreshing ??= (async () => {
      stats.buildIdRefreshes++;
      buildId = loadBuildId();
      try {
        const fresh = await buildId;
        log(`[scrape] build id refreshed: ${fresh}`);
        return fresh;
      } finally {
        refreshing = undefined;
      }
    })();
    return refreshing;
  }

  const dataUrl = (id: string, path: string, query: string) =>
    `${baseUrl}/_next/data/${id}/${locale}/${path}.json${query ? `?${query}` : ""}`;

  async function fetchDataRoute(path: string, query: string): Promise<Fetched> {
    const once = async (id: string): Promise<Fetched> => {
      const url = dataUrl(id, path, query);
      const { body } = await getJson(url);
      if (!isRecord(body)) throw new Error(`${url}: response is not an object`);
      if (body.notFound === true) throw new ListingGoneError(url, "notFound");
      const pageProps = body.pageProps;
      if (!isRecord(pageProps)) throw new Error(`${url}: response has no pageProps`);
      const redirect = pageProps["__N_REDIRECT"];
      if (typeof redirect === "string") {
        throw new ListingGoneError(url, redirect);
      }
      return { pageProps, fromCache: false, url };
    };

    const id = await getBuildId();
    try {
      return await once(id);
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 404)) throw error;
      const fresh = await refreshBuildId(id);
      if (fresh === id) throw error;
      return once(fresh);
    }
  }

  async function fetchHtmlPage(path: string, query: string): Promise<Fetched> {
    stats.htmlFallbacks++;
    const url = `${baseUrl}/${locale}/${path}${query ? `?${query}` : ""}`;
    const res = await getText(url);
    const finalPath = new URL(res.url || url).pathname;
    const wantedPath = new URL(url).pathname;
    if (decodeURIComponent(finalPath) !== decodeURIComponent(wantedPath)) {
      throw new ListingGoneError(url, finalPath);
    }
    return { pageProps: extractNextDataPageProps(res.body), fromCache: false, url };
  }

  /**
   * `pageProps` of `<locale>/<path>`: from the cache when fresh enough, else the data route,
   * else the HTML page. `ListingGoneError` is thrown as is (no HTML fallback).
   */
  async function obtain(cacheKey: string, path: string, opts: ObtainOptions): Promise<Fetched> {
    const cached = await cache?.get<PageProps>(cacheKey, offline ? Infinity : maxAgeMs);
    if (cached) {
      stats.cacheHits++;
      return {
        pageProps: cached.body,
        fromCache: true,
        url: cached.url,
        fetchedAt: cached.fetchedAt,
      };
    }
    if (offline) throw new OfflineCacheMissError(cacheKey);

    let fetched: Fetched;
    try {
      fetched = await fetchDataRoute(path, opts.dataQuery);
    } catch (error) {
      if (error instanceof ListingGoneError) throw error;
      log(`[scrape] data route failed for ${cacheKey} (${errorMessage(error)}); trying HTML`);
      fetched = await fetchHtmlPage(path, opts.htmlQuery);
    }

    const pageProps = stripContactInformation(fetched.pageProps);
    opts.validate?.(pageProps, fetched.url);
    const fetchedAt = new Date().toISOString();
    await cache?.set(cacheKey, { url: fetched.url, fetchedAt, status: 200, body: pageProps });
    return { ...fetched, pageProps, fetchedAt };
  }

  return { getBuildId, refreshBuildId, obtain, stats };
}

export type NextSiteClient = ReturnType<typeof createNextSiteClient>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
