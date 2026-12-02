/** Listing sources (dependency-free, so client code can import it without drizzle). */

/** Where a listing was scraped from. */
export const LISTING_SOURCES = ["renthub", "propertyhub"] as const;
export type ListingSource = (typeof LISTING_SOURCES)[number];

/** propertyhub listing ids are stored as `ph-<propertyhub id>`; renthub ids are stored as is. */
export const PROPERTYHUB_ID_PREFIX = "ph-";
