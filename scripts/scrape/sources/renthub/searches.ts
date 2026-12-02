import type { SearchDef } from "../types";

/** A renthub zone search: `/en/<rentalPath>/<zone>?page=N[&<query>]`. */
export interface RenthubSearch extends SearchDef {
  rentalPath: string;
  zone: string;
  rentalType: "DAILY" | "MONTHLY";
  /** Extra query parameters sent to the data route and the HTML fallback. */
  query?: Readonly<Record<string, string>>;
}

/**
 * The renthub searches the scraper runs. `chiang-mai` is the whole province (Mae Rim included).
 * `short` lists monthly listings that also offer 1/3/6-month contracts.
 */
export const RENTHUB_SEARCHES = [
  {
    key: "daily",
    label: "renthub daily",
    rentalPath: "short-term-rental",
    zone: "chiang-mai",
    rentalType: "DAILY",
  },
  {
    key: "monthly",
    label: "renthub monthly",
    rentalPath: "apartment",
    zone: "chiang-mai",
    rentalType: "MONTHLY",
  },
  {
    key: "short",
    label: "renthub short contract",
    rentalPath: "apartment/short-term-monthly",
    zone: "chiang-mai",
    rentalType: "MONTHLY",
    query: { shortTerm: "SIX_MONTH" },
  },
] as const satisfies readonly RenthubSearch[];

export type RenthubSearchKey = (typeof RENTHUB_SEARCHES)[number]["key"];
