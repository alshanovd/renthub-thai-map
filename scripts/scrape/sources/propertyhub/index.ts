/** The propertyhub source: `Source` adapter over the propertyhub client, schemas and mapping. */
import { ListingGoneError } from "../../shared/next-site";
import type { Source, SourceDefinition } from "../types";
import { createPropertyhubClient, type PropertyhubSearchItem } from "./client";
import { toListingRow } from "./map";
import { parseListingPageProps } from "./schemas";
import { PROPERTYHUB_SEARCHES, type PropertyhubSearch } from "./searches";

/** Gone reason for listings outside Chiang Mai province (never stored). */
export const OUTSIDE_CHIANG_MAI = "outside Chiang Mai province";

export function createPropertyhubSource(
  options: Parameters<SourceDefinition["create"]>[0],
): Source<PropertyhubSearchItem, PropertyhubSearch> {
  const client = createPropertyhubClient(options);
  return {
    name: "propertyhub",
    searches: PROPERTYHUB_SEARCHES,
    stats: client.stats,

    async fetchSearchPage(search, page) {
      const result = await client.getSearchPage(search, page);
      return {
        items: result.listings,
        totalPages: result.totalPages,
        totalCount: result.totalCount,
        fromCache: result.fromCache,
      };
    },

    detailKey: (item) => item.id,

    async fetchListing(item, { searches, now }) {
      let fetched;
      try {
        fetched = await client.getListingDetail(item.slug, item.rawId);
      } catch (error) {
        if (error instanceof ListingGoneError) return { status: "gone", reason: error.redirect };
        throw error;
      }
      const parsed = parseListingPageProps(fetched.pageProps);
      if (!parsed.ok) {
        return { status: "invalid", error: parsed.error, fromCache: fetched.fromCache };
      }
      const { row, noLocation, outsideChiangMai } = toListingRow(parsed.data, {
        searches,
        now,
        detailFetchedAt: fetched.fetchedAt ? new Date(fetched.fetchedAt) : now,
      });
      if (outsideChiangMai) return { status: "gone", reason: OUTSIDE_CHIANG_MAI };
      return { status: "ok", row, noLocation, fromCache: fetched.fromCache };
    },
  };
}

export const propertyhubSource: SourceDefinition<PropertyhubSearch> = {
  name: "propertyhub",
  searches: PROPERTYHUB_SEARCHES,
  create: createPropertyhubSource,
};
