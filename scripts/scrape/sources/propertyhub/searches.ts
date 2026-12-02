import type { PropertyType } from "@/lib/db/schema";

import type { SearchDef } from "../types";

/**
 * A propertyhub search: `/en/<path>` for page 1, `/en/<path>/<N>` for page N (propertyhub pages
 * by path; `?page=N` is ignored by the data route and by most HTML pages).
 */
export interface PropertyhubSearch extends SearchDef {
  path: string;
  /** Property type of the listings this search returns. */
  propertyType: Extract<PropertyType, "CONDO" | "HOME" | "BUSINESS">;
}

/** The propertyhub searches the scraper runs (Chiang Mai province, for rent). */
export const PROPERTYHUB_SEARCHES = [
  {
    key: "ph-condo",
    label: "propertyhub condos",
    path: "condo-for-rent/chiang-mai",
    propertyType: "CONDO",
  },
  {
    key: "ph-home",
    label: "propertyhub houses",
    path: "home-for-rent/chiang-mai",
    propertyType: "HOME",
  },
  {
    key: "ph-business",
    label: "propertyhub business spaces",
    path: "business-for-rent/chiang-mai",
    propertyType: "BUSINESS",
  },
] as const satisfies readonly PropertyhubSearch[];

export type PropertyhubSearchKey = (typeof PROPERTYHUB_SEARCHES)[number]["key"];

/** Path of one page of a search (page 1 has no suffix: `/<path>/1` redirects). */
export function searchPagePath(search: PropertyhubSearch, page: number): string {
  return page <= 1 ? search.path : `${search.path}/${page}`;
}
