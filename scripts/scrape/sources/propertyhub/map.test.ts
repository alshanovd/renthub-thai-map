import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { REDACTED } from "../../shared/redact";
import {
  mapNearbyZones,
  mapPrice,
  mapShortTerms,
  parseAddress,
  propertyhubPropertyType,
  toListingRow,
} from "./map";
import { parseListingPageProps, type ListingDetail } from "./schemas";

type Raw = { pageProps: { listing: Record<string, unknown> } };
const raw = (name: string): Raw =>
  JSON.parse(
    readFileSync(path.join(import.meta.dirname, "../../__fixtures__/propertyhub", name), "utf8"),
  ) as Raw;

function parse(fixture: Raw, patch: Record<string, unknown> = {}): ListingDetail {
  const parsed = parseListingPageProps({
    listing: { ...fixture.pageProps.listing, ...patch },
  });
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.data;
}

const NOW = new Date("2026-12-03T00:00:00.000Z");
const options = { searches: ["ph-condo"], now: NOW };

describe("propertyhub toListingRow", () => {
  it("maps a condo, taking the location from the project when the listing has none", () => {
    const condo = raw("listing-condo.json");
    const project = condo.pageProps.listing.project as { location: { lat: number; lng: number } };
    const { row, noLocation, outsideChiangMai } = toListingRow(
      parse(condo, { location: null }),
      options,
    );
    expect(noLocation).toBe(false);
    expect(outsideChiangMai).toBe(false);
    expect(row).toMatchObject({
      id: "ph-6073433",
      source: "propertyhub",
      propertyType: "CONDO",
      slug: "2-br-condo-at-escent-ville-chiangmai-in-fa-ham-id-2926543",
      name: "Escent Ville Chiangmai",
      title: "Ground-Floor 2-BR Condo At Escent Ville Chiangmai In Fa Ham (ID 2926543)",
      lat: project.location.lat,
      lng: project.location.lng,
      province: "Chiang Mai",
      district: "Muang Chiang Mai",
      subdistrict: "Fa Ham",
      dailyType: "NO_DAILY_RENTAL",
      dailyMin: null,
      monthlyType: "AMOUNT",
      monthlyMin: 25000,
      monthlyMax: 25000,
      shortType: "NONE",
      shortTerms: {},
      sourceSearches: ["ph-condo"],
      firstSeenAt: NOW,
      lastSeenAt: NOW,
      detailFetchedAt: NOW,
      deletedAt: null,
      reviewCount: 0,
      reviewScore: null,
      fees: {},
      sponsorPackage: null,
    });
    expect(row.slugTh).toMatch(/^คอนโด/);
    expect(row.renthubUpdatedAt).toEqual(new Date("2026-12-02T18:57:22.189Z"));
    expect(row.rooms).toEqual([
      {
        name: "TWO_BED_ROOM",
        type: "TWO_BED_ROOM",
        minSize: 81,
        maxSize: 81,
        daily: { type: "NO_DAILY_RENTAL", min: null, max: null },
        monthly: { type: "AMOUNT", min: 25000, max: 25000 },
        available: null,
      },
    ]);
    expect(row.pictures?.[0]).toEqual({
      path: "/pictures/202605/20260521/6zxxXJ7RAi5bARcnYZGU/be7210af.jpg",
      caption: null,
    });
    expect(row.coverPicture).toBe("/pictures/202605/20260521/6zxxXJ7RAi5bARcnYZGU.jpg");
    expect(row.amenities).toMatchObject({ hasFurniture: false, hasLift: false });
    expect(Object.values(row.amenities ?? {}).every((v) => typeof v === "boolean")).toBe(true);
    expect(row.nearbyZones?.[0]).toEqual({
      name: "Bikky Arcade Chiang Mai",
      zoneType: "AREA",
      distance: 1176,
    });
  });

  it("prefers the listing's own location over the project's", () => {
    const condo = raw("listing-condo.json");
    const own = condo.pageProps.listing.location as { lat: number; lng: number };
    const { row } = toListingRow(parse(condo), options);
    expect([row.lat, row.lng]).toEqual([own.lat, own.lng]);
  });

  it("maps a house with its own location, title as name and house size", () => {
    const { row, noLocation } = toListingRow(parse(raw("listing-home.json")), {
      searches: ["ph-home"],
      now: NOW,
    });
    expect(noLocation).toBe(false);
    expect(row).toMatchObject({
      id: "ph-6480699",
      propertyType: "HOME",
      lat: 18.8556112,
      lng: 99.0004683,
      name: "Central Chiangmai 3.7km. Beautiful like-new 2story detached house 900m. Nakornpayap Inter Sch Likhi",
      district: "Muang Chiang Mai",
      province: "Chiang Mai",
      dailyType: "NO_DAILY_RENTAL",
      monthlyType: "AMOUNT",
      monthlyMin: 16999,
    });
    expect(row.rooms?.[0]).toMatchObject({ name: null, minSize: 180, maxSize: 180 });
  });

  it("has no location when neither the listing nor the project has one", () => {
    const { row, noLocation } = toListingRow(
      parse(raw("listing-condo.json"), { location: null, project: null }),
      options,
    );
    expect(noLocation).toBe(true);
    expect([row.lat, row.lng]).toEqual([null, null]);
  });

  it("maps daily, monthly and short-term prices", () => {
    const detail = parse(raw("listing-condo.json"), {
      price: {
        forRent: {
          daily: { type: "AMOUNT", price: 1200 },
          monthly: { type: "CALL", price: 0 },
          monthly1: { price: 15000 },
          monthly3: { price: null },
          monthly6: { price: 12000 },
        },
      },
    });
    const { row } = toListingRow(detail, options);
    expect(row).toMatchObject({
      dailyType: "AMOUNT",
      dailyMin: 1200,
      dailyMax: 1200,
      monthlyType: "CALL",
      monthlyMin: null,
      monthlyMax: null,
      shortType: "AMOUNT",
      shortMin: 12000,
      shortMax: 15000,
      shortTerms: {
        oneMonth: { type: "AMOUNT", min: 15000, max: 15000 },
        sixMonth: { type: "AMOUNT", min: 12000, max: 12000 },
      },
    });
  });

  it("stores contacts only in `contacts`, never in free text or other fields", () => {
    const fixture = raw("listing-condo.json");
    const { row } = toListingRow(parse(fixture), options);
    expect(row.contacts).toEqual({
      name: "Test Owner",
      phones: ["081-234-5678"],
      lineId: "test-line-id",
      whatsapp: "+66 81 234 5678",
      email: "owner@example.com",
      isAgency: true,
      companyName: "Example Realty",
    });
    const { contacts: _contacts, ...rest } = row;
    const json = JSON.stringify(rest);
    expect(json).not.toMatch(/081-?234-?5678|0812345678/);
    expect(json).not.toContain("owner@example.com");
    expect(json).not.toContain("test-line-id");
    expect(json).not.toMatch(/999999|test-owner-slug|test-profile/);
    expect(row.description).toContain(REDACTED);
  });

  it("flags listings outside Chiang Mai province", () => {
    const outside = (patch: Record<string, unknown>) =>
      toListingRow(parse(raw("listing-home.json"), patch), options).outsideChiangMai;
    expect(outside({})).toBe(false);
    expect(outside({ address: "Mueang Lamphun Lamphun" })).toBe(true);
    const condo = raw("listing-condo.json");
    const project = condo.pageProps.listing.project as Record<string, unknown>;
    expect(
      toListingRow(parse(condo, { project: { ...project, provinceCode: 51 } }), options)
        .outsideChiangMai,
    ).toBe(true);
  });
});

describe("propertyhub mapping helpers", () => {
  it("maps prices, missing ones to NO_*_RENTAL", () => {
    expect(mapPrice(null, "NO_DAILY_RENTAL")).toEqual({
      type: "NO_DAILY_RENTAL",
      min: null,
      max: null,
    });
    expect(mapPrice({ type: null, price: null }, "NO_MONTHLY_RENTAL").type).toBe(
      "NO_MONTHLY_RENTAL",
    );
    expect(mapPrice({ type: "AMOUNT", price: 0 }, "X")).toEqual({
      type: "AMOUNT",
      min: null,
      max: null,
    });
    expect(mapPrice({ type: "AMOUNT", price: 9000 }, "X")).toEqual({
      type: "AMOUNT",
      min: 9000,
      max: 9000,
    });
  });

  it("ignores short terms without an amount", () => {
    expect(
      mapShortTerms({
        monthly1: { type: "CALL", price: null },
        monthly3: { type: "AMOUNT", price: 0 },
      }),
    ).toEqual({ type: "NONE", min: null, max: null, terms: {} });
  });

  it("splits the address into district and province", () => {
    expect(parseAddress("Muang Chiang Mai Chiang Mai")).toEqual({
      district: "Muang Chiang Mai",
      province: "Chiang Mai",
      outside: false,
    });
    expect(parseAddress("Hang Dong Chiang Mai")).toMatchObject({ district: "Hang Dong" });
    expect(parseAddress("")).toEqual({ district: null, province: null, outside: false });
    expect(parseAddress("Chiang Mai")).toEqual({
      district: null,
      province: "Chiang Mai",
      outside: false,
    });
  });

  it("maps property types", () => {
    expect(propertyhubPropertyType("CONDO")).toBe("CONDO");
    expect(propertyhubPropertyType("HOME")).toBe("HOME");
    expect(propertyhubPropertyType("APARTMENT")).toBe("BUSINESS");
    expect(propertyhubPropertyType("FACTORY", ["ph-business"])).toBe("BUSINESS");
    expect(propertyhubPropertyType("TWIN_HOUSE", ["ph-home"])).toBe("HOME");
    expect(propertyhubPropertyType("APARTMENT", ["ph-business", "ph-condo"])).toBe("CONDO");
  });

  it("keeps the nearest zones that have a distance", () => {
    const zones = mapNearbyZones({
      AREA: [
        { name: "Far", zoneType: "AREA", distance: 3000 },
        { name: "Near", zoneType: "AREA", distance: 100 },
      ],
      DISTRICT: [{ name: "Some district", zoneType: "DISTRICT", distance: null }],
    });
    expect(zones.map((z) => z.name)).toEqual(["Near", "Far"]);
  });
});
