/**
 * zod schemas for the renthub fields we use. `z.object` strips unknown keys, so `__typename` and
 * everything else we don't model never make it past parsing (`fee` and `amenities` are kept as
 * loose records and cleaned in `map.ts`; `contactInformation` is normalized by
 * `shared/contacts.ts`).
 */
import { z } from "zod";

import { RawContactsSchema } from "../../shared/contacts";

const optionalText = z.string().nullish();
const optionalNumber = z.number().nullish();

export const PriceRangeSchema = z.object({
  type: z.string(),
  minPrice: optionalNumber,
  maxPrice: optionalNumber,
});
export type RawPriceRange = z.infer<typeof PriceRangeSchema>;

/** One short-contract term of a listing's `price.shortTerm`. */
export const ShortTermRangeSchema = z.object({
  shortContract: z.boolean().nullish(),
  minPrice: optionalNumber,
  maxPrice: optionalNumber,
});

/** A listing's `price.shortTerm`: per-month prices of 1/3/6-month contracts. */
export const ShortTermPriceSchema = ShortTermRangeSchema.extend({
  oneMonth: ShortTermRangeSchema.nullish(),
  threeMonth: ShortTermRangeSchema.nullish(),
  sixMonth: ShortTermRangeSchema.nullish(),
});
export type RawShortTermPrice = z.infer<typeof ShortTermPriceSchema>;

/** A room's `price.shortTerm` is flat: `{oneMonth: 6000, threeMonth: null, sixMonth: null}`. */
export const RoomShortTermSchema = z.object({
  oneMonth: optionalNumber,
  threeMonth: optionalNumber,
  sixMonth: optionalNumber,
});
export type RawRoomShortTerm = z.infer<typeof RoomShortTermSchema>;

export const PriceSchema = z.object({
  daily: PriceRangeSchema,
  monthly: PriceRangeSchema,
  shortTerm: ShortTermPriceSchema.nullish(),
});

export const RoomPriceSchema = z.object({
  daily: PriceRangeSchema,
  monthly: PriceRangeSchema,
  shortTerm: RoomShortTermSchema.nullish(),
});

export const SearchListingSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  price: PriceSchema,
  province: optionalText,
  district: optionalText,
  subdistrict: optionalText,
  coverPicture: optionalText,
  apartmentIsHotel: z.boolean().nullish(),
  updatedAt: optionalText,
  refreshedAt: optionalText,
});
export type SearchListing = z.infer<typeof SearchListingSchema>;

export const SearchPageSchema = z.object({
  listings: z.array(SearchListingSchema),
  pagination: z.object({
    page: z.number(),
    perPage: z.number(),
    totalCount: z.number(),
    totalPages: z.number(),
  }),
});
export type SearchPageData = z.infer<typeof SearchPageSchema>;

export const RoomSchema = z.object({
  roomName: optionalText,
  roomType: optionalText,
  minSize: optionalNumber,
  maxSize: optionalNumber,
  price: RoomPriceSchema.nullish(),
  availability: z.boolean().nullish(),
});

export const PictureSchema = z.object({
  pictureUrl: z.string(),
  caption: optionalText,
  position: optionalNumber,
});

export const NearbyZoneSchema = z.object({
  name: z.string(),
  zoneType: optionalText,
  distance: optionalNumber,
});

export const ListingDetailSchema = z.object({
  id: z.string(),
  slug: z.string(),
  slugPerLocale: z.object({ en: optionalText, th: optionalText }).nullish(),
  name: z.string(),
  title: optionalText,
  description: optionalText,

  province: optionalText,
  district: optionalText,
  subdistrict: optionalText,
  road: optionalText,
  street: optionalText,
  houseNumber: optionalText,

  location: z.object({ lat: z.number().nullable(), lng: z.number().nullable() }).nullable(),

  propertyType: optionalText,
  /** Null on detail pages today; the search result item carries the real flag. */
  apartmentIsHotel: z.boolean().nullish(),

  price: PriceSchema,
  rooms: z.array(RoomSchema).nullish(),
  pictures: z.array(PictureSchema).nullish(),
  coverPicture: optionalText,

  amenities: z.record(z.string(), z.unknown()).nullish(),
  fee: z.unknown(),
  nearbyZones: z.array(NearbyZoneSchema).nullish(),
  review: z.object({ totalCount: optionalNumber, score: optionalNumber }).nullish(),

  /** Owner contacts: an array of `{name, email, lineId, whatsApp, phone[]}` (lenient). */
  contactInformation: RawContactsSchema,

  sponsorPackage: optionalText,
  displayStatus: optionalText,
  totalView: optionalNumber,
  updatedAt: optionalText,
  refreshedAt: optionalText,
});
export type ListingDetail = z.infer<typeof ListingDetailSchema>;

/** `pageProps` of a listing detail page. */
export const ListingPagePropsSchema = z.object({ listing: ListingDetailSchema });

/** One line per zod issue: `listing.price.daily.type: Invalid input: expected string`. */
export function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

export type ParseResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** Validates a detail page's `pageProps`; never throws. */
export function parseListingPageProps(pageProps: unknown): ParseResult<ListingDetail> {
  const result = ListingPagePropsSchema.safeParse(pageProps);
  return result.success
    ? { ok: true, data: result.data.listing }
    : { ok: false, error: formatIssues(result.error) };
}
