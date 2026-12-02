/** The renthub source: `Source` adapter over the renthub client, schemas and mapping. */
import { ListingGoneError } from "../../shared/next-site";
import type { Source, SourceDefinition } from "../types";
import { createRenthubClient, type RenthubSearchItem } from "./client";
import { toListingRow } from "./map";
import { parseListingPageProps } from "./schemas";
import { RENTHUB_SEARCHES, type RenthubSearch } from "./searches";

export function createRenthubSource(
  options: Parameters<SourceDefinition["create"]>[0],
): Source<RenthubSearchItem, RenthubSearch> {
  const client = createRenthubClient(options);
  return {
    name: "renthub",
    searches: RENTHUB_SEARCHES,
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

    detailKey: (item) => item.slug,

    async fetchListing(item, { searches, now }) {
      let fetched;
      try {
        fetched = await client.getListingDetail(item.slug);
      } catch (error) {
        if (error instanceof ListingGoneError) return { status: "gone", reason: error.redirect };
        throw error;
      }
      const parsed = parseListingPageProps(fetched.pageProps);
      if (!parsed.ok)
        return { status: "invalid", error: parsed.error, fromCache: fetched.fromCache };
      const { row, noLocation } = toListingRow(parsed.data, {
        searches,
        now,
        detailFetchedAt: fetched.fetchedAt ? new Date(fetched.fetchedAt) : now,
        isHotel: item.isHotel,
      });
      return { status: "ok", row, noLocation, fromCache: fetched.fromCache };
    },
  };
}

export const renthubSource: SourceDefinition<RenthubSearch> = {
  name: "renthub",
  searches: RENTHUB_SEARCHES,
  create: createRenthubSource,
};
