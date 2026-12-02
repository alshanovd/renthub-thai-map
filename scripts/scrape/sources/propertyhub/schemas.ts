/**
 * zod schemas for the propertyhub fields we use. `z.object` strips unknown keys, so `userId`,
 * `userSlug`, `profilePicture` and everything else we don't model never make it past parsing.
 * `contactInformation` is normalized by `shared/contacts.ts`.
 */
import { z } from "zod";

import { RawContactsSchema } from "../../shared/contacts";

const optionalText = z.string().nullish();
const optionalNumber = z.number().nullish();

/** A number that propertyhub sometimes sends as a string (`"4"`); anything else becomes null. */
const looseNumber = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((value) => {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  })
  .catch(null);

/** `{type: "AMOUNT" | "CALL" | "NO_DAILY_RENTAL" | …, price}` (null when not offered). */
export const PhPriceSchema = z.object({
  type: optionalText,
  price: looseNumber,
});
export type RawPhPrice = z.infer<typeof PhPriceSchema>;

export const ForRentSchema = z.object({
  daily: PhPriceSchema.nullish(),
  monthly: PhPriceSchema.nullish(),
  /** Per-month price of a 1/3/6-month contract: `{price}` (no `type`), null when not offered. */
  monthly1: PhPriceSchema.nullish(),
  monthly3: PhPriceSchema.nullish(),
  monthly6: PhPriceSchema.nullish(),
});
export type RawForRent = z.infer<typeof ForRentSchema>;

const LocationSchema = z.object({ lat: z.number().nullish(), lng: z.number().nullish() });

export const ProjectSchema = z.object({
  id: z.union([z.string(), z.number()]).nullish(),
  name: optionalText,
  nameEnglish: optionalText,
  address: optionalText,
  provinceCode: looseNumber,
  location: LocationSchema.nullish(),
});

export const NearbyZoneSchema = z.object({
  name: z.string(),
  zoneType: optionalText,
  distance: optionalNumber,
  zoneInformation: z
    .object({ districtCode: looseNumber, provinceCode: looseNumber })
    .nullish()
    .catch(null),
});
export type RawNearbyZone = z.infer<typeof NearbyZoneSchema>;

export const ImageSchema = z.object({
  pictureUrl: optionalText,
  thumbnailUrl: optionalText,
});

export const RoomInformationSchema = z.object({
  numberOfBed: looseNumber,
  numberOfBath: looseNumber,
  roomArea: looseNumber,
  onFloor: z.union([z.string(), z.number()]).nullish(),
  roomType: optionalText,
});

export const LandAndHouseSchema = z.object({
  numberOfBed: looseNumber,
  numberOfBath: looseNumber,
  usableArea: looseNumber,
  landSize: looseNumber,
  roomType: optionalText,
});

export const ListingDetailSchema = z.object({
  id: z.union([z.number(), z.string()]).transform(String),
  slug: z.string(),
  title: optionalText,
  /** Description, HTML. */
  detail: optionalText,
  languages: z.object({ en: optionalText, th: optionalText }).nullish(),

  propertyType: optionalText,
  postType: optionalText,
  displayStatus: optionalText,

  location: LocationSchema.nullish(),
  address: optionalText,
  project: ProjectSchema.nullish(),
  nearbyZones: z.record(z.string(), z.array(NearbyZoneSchema).nullish()).nullish(),

  roomInformation: RoomInformationSchema.nullish(),
  landAndHouseInformation: LandAndHouseSchema.nullish(),
  amenities: z.record(z.string(), z.unknown()).nullish(),

  price: z.object({ forRent: ForRentSchema.nullish() }),

  images: z.array(ImageSchema).nullish(),
  coverPicture: optionalText,

  /** Owner contacts: an array of `{name, phone: string[], lineId, whatsapp, email, …}`. */
  contactInformation: RawContactsSchema,

  totalView: optionalNumber,
  updatedAt: optionalText,
  refreshedAt: optionalText,
});
export type ListingDetail = z.infer<typeof ListingDetailSchema>;

/** `pageProps` of a listing detail page. */
export const ListingPagePropsSchema = z.object({ listing: ListingDetailSchema });

/** One line per zod issue: `listing.price: Invalid input: expected object`. */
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
