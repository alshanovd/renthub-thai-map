import { describe, expect, it } from "vitest";

import {
  allSources,
  allTypes,
  normalizeSources,
  normalizeTypes,
  propertyTypeLabel,
  TYPE_KEYS,
  toggleType,
  typeKeyOf,
  typePicked,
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

describe("toggleType", () => {
  it("picks only the clicked type when all are on", () => {
    expect(toggleType(TYPE_KEYS, "condo")).toEqual(["condo"]);
    expect(TYPE_KEYS.some((key) => typePicked(TYPE_KEYS, key))).toBe(false);
  });

  it("then adds or removes types, in canonical order", () => {
    expect(toggleType(["condo"], "apartment")).toEqual(["apartment", "condo"]);
    expect(toggleType(["apartment", "condo"], "apartment")).toEqual(["condo"]);
    expect(typePicked(["condo"], "condo")).toBe(true);
    expect(typePicked(["condo"], "hotel")).toBe(false);
  });

  it("goes back to all types when the last one is removed or the last missing one added", () => {
    expect(toggleType(["condo"], "condo")).toEqual([...TYPE_KEYS]);
    expect(toggleType(["apartment", "hotel", "condo", "house"], "business")).toEqual([
      ...TYPE_KEYS,
    ]);
  });
});
