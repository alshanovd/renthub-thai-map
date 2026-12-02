import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { REDACTED } from "../../shared/redact";
import {
  mapRoomShortTerm,
  mapShortTerm,
  renthubPropertyType,
  toListingRow,
  type ToRowOptions,
} from "./map";
import { ListingDetailSchema, parseListingPageProps, type ListingDetail } from "./schemas";

const rawFixture = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, "../../__fixtures__/renthub/listing-detail.json"),
    "utf8",
  ),
) as { pageProps: { listing: Record<string, unknown> } };

const rawListing = () => structuredClone(rawFixture.pageProps.listing);
const parse = (listing: Record<string, unknown>): ListingDetail =>
  ListingDetailSchema.parse(listing);
const NOW = new Date("2026-10-12T00:00:00.000Z");
const DAILY: ToRowOptions = { searches: ["daily"], now: NOW };

describe("toListingRow (smith-residence-chiang-mai)", () => {
  const { row, noLocation } = toListingRow(parse(rawListing()), DAILY);

  it("maps identity, address and metadata", () => {
    expect(row).toMatchObject({
      id: "63185",
      slug: "smith-residence-chiang-mai",
      slugTh: "สมิทธ์-เรสซิเด้นซ์-เชียงใหม่",
      name: "Smith Residence (Chiang Mai)",
      title: null,
      province: "Chiang Mai",
      district: "Muang Chiang Mai",
      subdistrict: "Hai Ya",
      road: null,
      sponsorPackage: "PREMIUM",
      totalViews: 69085,
      reviewCount: 0,
      reviewScore: null,
      sourceSearches: ["daily"],
      firstSeenAt: NOW,
      lastSeenAt: NOW,
      detailFetchedAt: NOW,
      deletedAt: null,
    });
    expect(row.renthubUpdatedAt).toEqual(new Date("2026-08-13T02:59:49.800Z"));
  });

  it("keeps the location", () => {
    expect(noLocation).toBe(false);
    expect(row.lat).toBeCloseTo(18.779, 3);
    expect(row.lng).toBeCloseTo(98.988, 3);
  });

  it("maps prices and rooms", () => {
    expect(row).toMatchObject({
      dailyType: "AMOUNT",
      dailyMin: 750,
      dailyMax: 950,
      monthlyType: "AMOUNT",
      monthlyMin: 9500,
      monthlyMax: 21000,
    });
    expect(row.rooms?.[0]).toEqual({
      name: "STUDIO",
      type: "STUDIO",
      minSize: 32,
      maxSize: 32,
      daily: { type: "AMOUNT", min: 750, max: 950 },
      monthly: { type: "AMOUNT", min: 9500, max: 9500 },
      short: {
        oneMonth: { type: "AMOUNT", min: 9500, max: 9500 },
        threeMonth: { type: "AMOUNT", min: 9500, max: 9500 },
        sixMonth: { type: "AMOUNT", min: 9500, max: 9500 },
      },
      available: false,
    });
    expect(row).toMatchObject({ shortType: "AMOUNT", shortMin: 9500, shortMax: 20000 });
  });

  it("keeps the first 5 nearby zones", () => {
    expect(row.nearbyZones).toHaveLength(5);
    expect(row.nearbyZones?.[0]).toEqual({
      name: "Robinson Chiangmai",
      zoneType: "SHOPPING",
      distance: 1681,
    });
  });

  it("strips __typename from every JSON column", () => {
    const json = JSON.stringify([
      row.pictures,
      row.rooms,
      row.amenities,
      row.fees,
      row.nearbyZones,
    ]);
    expect(json).not.toContain("__typename");
    expect(row.amenities).toMatchObject({ hasAir: true, hasPool: true });
    expect(row.fees).toMatchObject({ water: { type: "AMOUNT", unitPrice: 30 } });
  });
});

describe("prices", () => {
  it("maps a CALL daily price on the whole listing", () => {
    const listing = rawListing();
    (listing.price as { daily: unknown }).daily = { type: "CALL", minPrice: 0, maxPrice: 0 };
    const { row } = toListingRow(parse(listing), DAILY);
    expect([row.dailyType, row.dailyMin, row.dailyMax]).toEqual(["CALL", null, null]);
  });
});

describe("location", () => {
  it.each([
    ["null", null],
    ["zero", { lat: 0, lng: 0 }],
    ["outside Thailand", { lat: 48.85, lng: 2.35 }],
    ["swapped lat/lng", { lat: 98.98, lng: 18.78 }],
    ["null coordinates", { lat: null, lng: null }],
  ])("%s becomes no location", (_, location) => {
    const listing = rawListing();
    listing.location = location;
    const { row, noLocation } = toListingRow(parse(listing), DAILY);
    expect(noLocation).toBe(true);
    expect([row.lat, row.lng]).toEqual([null, null]);
  });
});

describe("pictures", () => {
  it("orders by position and falls back to the first picture as cover", () => {
    const listing = rawListing();
    const pictures = listing.pictures as Array<Record<string, unknown>>;
    listing.pictures = [
      { ...pictures[0], position: 3, caption: "third" },
      { ...pictures[1], position: 1, caption: "" },
      { ...pictures[2], position: 2 },
    ];
    listing.coverPicture = null;
    const { row } = toListingRow(parse(listing), DAILY);
    expect(row.pictures).toEqual([
      { path: pictures[1]?.pictureUrl, caption: null },
      { path: pictures[2]?.pictureUrl, caption: null },
      { path: pictures[0]?.pictureUrl, caption: "third" },
    ]);
    expect(row.coverPicture).toBe(pictures[1]?.pictureUrl);
  });
});

describe("contact information", () => {
  it("maps renthub contactInformation to normalized contacts", () => {
    const listing = rawListing();
    listing.contactInformation = [
      {
        __typename: "ContactInformationType",
        name: "  Fake Owner ",
        email: "owner@example.com",
        phone: [
          { range: null, extension: null, phoneNumber: "0800000000", isMobilePhone: true },
          { range: null, extension: "12", phoneNumber: "020000000", isMobilePhone: false },
          { range: null, extension: null, phoneNumber: "080-000-0000", isMobilePhone: true },
        ],
        lineId: "fakeline",
        whatsApp: "66",
      },
    ];
    const parsed = parseListingPageProps({ listing });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const { row } = toListingRow(parsed.data, DAILY);
    expect(row.contacts).toEqual({
      name: "Fake Owner",
      phones: ["0800000000", "020000000 ext 12"],
      lineId: "fakeline",
      email: "owner@example.com",
    });
    expect(JSON.stringify(row)).not.toContain("isMobilePhone");
  });

  it("is {} without contactInformation, and a bad shape doesn't invalidate the listing", () => {
    expect(toListingRow(parse(rawListing()), DAILY).row.contacts).toEqual({});
    const listing = rawListing();
    listing.contactInformation = "unexpected";
    const parsed = parseListingPageProps({ listing });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(toListingRow(parsed.data, DAILY).row.contacts).toEqual({});
  });
});

describe("redaction", () => {
  it("is applied to the description", () => {
    const listing = rawListing();
    listing.description = "<p>Contact Tel. 089-123-4567 or Line: @owner1</p>";
    const { row } = toListingRow(parse(listing), DAILY);
    expect(row.description).toBe(`<p>Contact Tel. ${REDACTED} or Line: ${REDACTED}</p>`);
  });
});

const term = (shortContract: boolean, price: number | null) => ({
  shortContract,
  minPrice: price,
  maxPrice: price,
});

describe("source, property type and short-term prices", () => {
  it("marks a renthub listing without short contracts", () => {
    const listing = rawListing();
    delete (listing.price as { shortTerm?: unknown }).shortTerm;
    const { row } = toListingRow(parse(listing), DAILY);
    expect(row).toMatchObject({
      source: "renthub",
      propertyType: "APARTMENT",
      shortType: "NONE",
      shortMin: null,
      shortMax: null,
      shortTerms: {},
    });
  });

  it("maps a short-contract hotel (rimnahome-181)", () => {
    const raw = JSON.parse(
      readFileSync(
        path.join(import.meta.dirname, "../../__fixtures__/renthub/listing-detail-short.json"),
        "utf8",
      ),
    ) as { pageProps: { listing: Record<string, unknown> } };
    const { row } = toListingRow(parse(raw.pageProps.listing), {
      searches: ["monthly", "short"],
      now: NOW,
      isHotel: true,
    });
    expect(row).toMatchObject({
      id: "68193",
      source: "renthub",
      propertyType: "HOTEL",
      shortType: "AMOUNT",
      shortMin: 6600,
      shortMax: 10000,
      shortTerms: {
        oneMonth: { type: "AMOUNT", min: 10000, max: 10000 },
        threeMonth: { type: "AMOUNT", min: 8000, max: 8000 },
        sixMonth: { type: "AMOUNT", min: 6600, max: 6600 },
      },
      sourceSearches: ["monthly", "short"],
    });
    expect(row.rooms?.[0]?.short).toEqual({
      oneMonth: { type: "AMOUNT", min: 10000, max: 10000 },
      threeMonth: { type: "AMOUNT", min: 8000, max: 8000 },
      sixMonth: { type: "AMOUNT", min: 6600, max: 6600 },
    });
    expect(JSON.stringify(row.shortTerms)).not.toContain("shortContract");
  });

  it("keeps only offered terms with an amount", () => {
    expect(
      mapShortTerm({
        shortContract: true,
        minPrice: 6000,
        maxPrice: 6000,
        oneMonth: term(true, 6000),
        threeMonth: term(false, null),
        sixMonth: term(true, 0),
      }),
    ).toEqual({
      type: "AMOUNT",
      min: 6000,
      max: 6000,
      terms: { oneMonth: { type: "AMOUNT", min: 6000, max: 6000 } },
    });
    const none = { type: "NONE", min: null, max: null, terms: {} };
    expect(mapShortTerm(null)).toEqual(none);
    expect(
      mapShortTerm({ shortContract: false, oneMonth: term(true, 5000), sixMonth: null }),
    ).toEqual(none);
    expect(mapShortTerm({ shortContract: true, oneMonth: term(true, null) })).toEqual(none);
  });

  it("maps a room's flat short-term prices", () => {
    expect(mapRoomShortTerm({ oneMonth: 6000, threeMonth: null, sixMonth: 0 })).toEqual({
      oneMonth: { type: "AMOUNT", min: 6000, max: 6000 },
    });
    expect(mapRoomShortTerm({ oneMonth: null })).toBeUndefined();
    expect(mapRoomShortTerm(undefined)).toBeUndefined();
  });

  it("prefers the detail's hotel flag, then the search item's", () => {
    expect(renthubPropertyType(true)).toBe("HOTEL");
    expect(renthubPropertyType(false)).toBe("APARTMENT");
    expect(renthubPropertyType(null)).toBe("APARTMENT");
    const listing = rawListing();
    listing.apartmentIsHotel = true;
    expect(toListingRow(parse(listing), { ...DAILY, isHotel: false }).row.propertyType).toBe(
      "HOTEL",
    );
  });
});
