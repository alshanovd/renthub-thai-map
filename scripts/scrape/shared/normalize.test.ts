import { describe, expect, it } from "vitest";

import { normalizeLocation, normalizePrice, stripTypename } from "./normalize";

describe("normalizePrice", () => {
  it("keeps AMOUNT prices", () => {
    expect(normalizePrice({ type: "AMOUNT", minPrice: 500, maxPrice: 700 })).toEqual({
      type: "AMOUNT",
      min: 500,
      max: 700,
    });
    expect(normalizePrice({ type: "AMOUNT", minPrice: 500, maxPrice: 0 })).toEqual({
      type: "AMOUNT",
      min: 500,
      max: 500,
    });
  });

  it("nulls CALL / NO_DAILY_RENTAL and zero/null AMOUNT prices", () => {
    expect(normalizePrice({ type: "CALL", minPrice: 0, maxPrice: 0 })).toEqual({
      type: "CALL",
      min: null,
      max: null,
    });
    expect(normalizePrice({ type: "NO_DAILY_RENTAL", minPrice: null, maxPrice: null })).toEqual({
      type: "NO_DAILY_RENTAL",
      min: null,
      max: null,
    });
    expect(normalizePrice({ type: "AMOUNT", minPrice: 0, maxPrice: 900 })).toEqual({
      type: "AMOUNT",
      min: null,
      max: null,
    });
    expect(normalizePrice({ type: "AMOUNT", minPrice: null })).toEqual({
      type: "AMOUNT",
      min: null,
      max: null,
    });
  });
});

describe("normalizeLocation", () => {
  it("keeps a coordinate inside Thailand", () => {
    expect(normalizeLocation({ lat: 18.79, lng: 98.98 })).toEqual({ lat: 18.79, lng: 98.98 });
  });

  it.each([
    ["null", null],
    ["zero", { lat: 0, lng: 0 }],
    ["outside Thailand", { lat: 48.85, lng: 2.35 }],
    ["swapped lat/lng", { lat: 98.98, lng: 18.78 }],
    ["null coordinates", { lat: null, lng: null }],
  ])("%s becomes null", (_, location) => {
    expect(normalizeLocation(location)).toBeNull();
  });
});

describe("stripTypename", () => {
  it("removes __typename recursively, including in arrays", () => {
    expect(stripTypename({ __typename: "A", a: [{ __typename: "B", b: 1 }], c: null })).toEqual({
      a: [{ b: 1 }],
      c: null,
    });
  });
});
