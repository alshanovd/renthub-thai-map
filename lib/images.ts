import { type ListingSource, PROPERTYHUB_ID_PREFIX } from "@/lib/db/sources";

/** Image CDN of each source; photos are hotlinked from here, never stored or proxied. */
export const CDN_BASES = {
  renthub: "https://bcdn.renthub.in.th",
  propertyhub: "https://bcdn.propertyhub.in.th",
} as const satisfies Record<ListingSource, string>;

/** Public site of each source. */
export const SITE_BASES = {
  renthub: "https://www.renthub.in.th",
  propertyhub: "https://propertyhub.in.th",
} as const satisfies Record<ListingSource, string>;

/** ~8 KB thumbnail for a CDN path such as `/listing_picture/…jpg` (both CDNs support it). */
export function thumbUrl(path: string, source: ListingSource): string {
  return `${CDN_BASES[source]}${path}?class=thumbnail`;
}

/** Full-size image for a CDN path. */
export function fullUrl(path: string, source: ListingSource): string {
  return `${CDN_BASES[source]}${path}`;
}

const thumbBuilders = {
  renthub: (path: string) => thumbUrl(path, "renthub"),
  propertyhub: (path: string) => thumbUrl(path, "propertyhub"),
} as const satisfies Record<ListingSource, (path: string) => string>;

/** A stable `path → thumbnail URL` function per source (for hooks that take a URL builder). */
export function thumbUrlFor(source: ListingSource): (path: string) => string {
  return thumbBuilders[source];
}

/**
 * Public page of a listing: renthub `…/en/<slug>`, propertyhub `…/en/listings/<slug>---<id>`
 * (stored ids are `ph-<id>`).
 */
export function listingUrl(listing: { source: ListingSource; slug: string; id: string }): string {
  if (listing.source === "propertyhub") {
    const rawId = listing.id.startsWith(PROPERTYHUB_ID_PREFIX)
      ? listing.id.slice(PROPERTYHUB_ID_PREFIX.length)
      : listing.id;
    return `${SITE_BASES.propertyhub}/en/listings/${encodeURIComponent(listing.slug)}---${encodeURIComponent(rawId)}`;
  }
  return `${SITE_BASES.renthub}/en/${encodeURIComponent(listing.slug)}`;
}
