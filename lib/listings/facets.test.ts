import { describe, expect, it } from "vitest";

import {
  allSources,
  allTypes,
  normalizeSources,
  normalizeTypes,
  propertyTypeLabel,
  TYPE_KEYS,
  typeKeyOf,
} from "./facets";

describe("property types", () => {
  it("maps DB types to filter values; null is an apartment", () => {
    expect(typeKeyOf("HOME")).toBe("house");
    expect(typeKeyOf("CONDO")).toBe("condo");
    expect(typeKeyOf(null)).toBe("apartment");
    expect(typeKeyOf("CASTLE")).toBeNull();
    expect(propertyTypeLabel("HOTEL")).toBe("Hotel");
    expect(propertyTypeLabel(null)).toBe("Apartment");
    expect(propertyTypeLabel("CASTLE")).toBeNull();
  });

  it("normalizes selections to canonical order; empty or unknown means all", () => {
    expect(normalizeTypes(["house", "condo", "house"])).toEqual(["condo", "house"]);
    expect(normalizeTypes([])).toEqual([...TYPE_KEYS]);
    expect(normalizeTypes(["castle"])).toEqual([...TYPE_KEYS]);
    expect(allTypes(normalizeTypes([]))).toBe(true);
    expect(allTypes(["condo"])).toBe(false);
    expect(normalizeSources(["propertyhub", "renthub"])).toEqual(["renthub", "propertyhub"]);
    expect(allSources(["renthub"])).toBe(false);
  });
});
