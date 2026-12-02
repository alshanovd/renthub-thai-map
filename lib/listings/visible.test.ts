import { describe, expect, it } from "vitest";

import type { Bounds } from "@/lib/store";

import { DEFAULT_SEARCH } from "./filter";

import type { Pin } from "./types";
import {
  chunkRows,
  computeTabCounts,
  computeVisibleItems,
  listColumns,
  mapEmptyState,
  pinsInView,
  rowIndexOf,
  type VisibleInput,
} from "./visible";

function pin(id: string, overrides: Partial<Pin> = {}): Pin {
  return { id, lat: 18.79, lng: 98.98, price: 500, kind: "amount", ...overrides };
}

const bounds: Bounds = { north: 18.8, south: 18.78, east: 99, west: 98.97 };
// Server order (e.g. price ascending): cheap, outside (in the expanded bbox only), pricey.
const cheap = pin("cheap", { price: 300 });
const outside = pin("out", { lat: 18.9, price: 400 });
const pricey = pin("pricey", { price: 700 });
const call = pin("call", { price: null, kind: "call" });
const pins = [cheap, outside, pricey, call];

const base: VisibleInput = {
  tab: "map",
  pins,
  bounds,
  selectedId: null,
  selectedPin: null,
  favoriteIds: [],
  noLocationIds: [],
};

const ids = (input: Partial<VisibleInput>) =>
  computeVisibleItems({ ...base, ...input }).map(
    (v) => `${v.id}${v.kept === "outside" ? "*" : v.kept === "filtered" ? "!" : ""}`,
  );

describe("computeVisibleItems: map tab", () => {
  it("keeps only pins inside the actual bounds, in the server's order", () => {
    expect(ids({})).toEqual(["cheap", "pricey", "call"]);
    expect(ids({ pins: [call, pricey, cheap] })).toEqual(["call", "pricey", "cheap"]);
  });

  it("carries the pin (for the skeleton's price)", () => {
    expect(computeVisibleItems(base)[0].pin).toBe(cheap);
  });

  it("is empty until the map reports its bounds", () => {
    expect(ids({ bounds: null })).toEqual([]);
  });

  it("doesn't duplicate a selected listing that's already in view", () => {
    expect(ids({ selectedId: "pricey" })).toEqual(["cheap", "pricey", "call"]);
  });

  it("prepends a selected pin that's loaded but outside the view", () => {
    expect(ids({ selectedId: "out" })).toEqual(["out*", "cheap", "pricey", "call"]);
  });

  it("keeps the selection from its card when the search filters it out", () => {
    const expensive = pin("expensive", { lat: 18.95, price: 5000 });
    expect(ids({ selectedId: "expensive", selectedPin: expensive })).toEqual([
      "expensive*",
      "cheap",
      "pricey",
      "call",
    ]);
  });

  it("marks a kept selection that fails the search as hidden by filters", () => {
    const expensive = pin("expensive", { lat: 18.95, price: 5000 });
    expect(ids({ selectedId: "expensive", selectedPin: expensive, selectedHidden: true })).toEqual([
      "expensive!",
      "cheap",
      "pricey",
      "call",
    ]);
    // Inside the view but filtered out: still hidden by filters, not "outside".
    const inside = pin("inside", { price: 5000 });
    expect(ids({ selectedId: "inside", selectedPin: inside, selectedHidden: true })).toEqual([
      "inside!",
      "cheap",
      "pricey",
      "call",
    ]);
    // Among the loaded pins it passes the search, whatever a stale flag says.
    expect(ids({ selectedId: "out", selectedHidden: true })).toEqual([
      "out*",
      "cheap",
      "pricey",
      "call",
    ]);
  });

  it("keeps a matching selection inside the view without a badge (drawn as a group mate)", () => {
    const member = pin("member", { price: 6500 });
    expect(ids({ selectedId: "member", selectedPin: member })).toEqual([
      "member",
      "cheap",
      "pricey",
      "call",
    ]);
  });

  it("keeps the selection before the bounds are known", () => {
    expect(ids({ bounds: null, selectedId: "out" })).toEqual(["out*"]);
  });

  it("shows nothing extra while the selection's location is unknown", () => {
    expect(ids({ selectedId: "missing" })).toEqual(["cheap", "pricey", "call"]);
    // A stale selectedPin of another listing is ignored.
    expect(ids({ selectedId: "missing", selectedPin: pin("other") })).toEqual([
      "cheap",
      "pricey",
      "call",
    ]);
  });
});

describe("computeVisibleItems: favorites tab", () => {
  it("is empty without favorites", () => {
    expect(ids({ tab: "favorites" })).toEqual([]);
  });

  it("ignores the search, bounds and selection; keeps favorite order once per id", () => {
    expect(
      ids({ tab: "favorites", favoriteIds: ["gone", "noloc", "out", "noloc"], selectedId: "x" }),
    ).toEqual(["gone", "noloc", "out"]);
  });
});

describe("computeVisibleItems: no-location tab", () => {
  it("lists the loaded no-location ids, ignoring bounds and selection", () => {
    expect(
      ids({ tab: "nolocation", bounds: null, selectedId: "out", noLocationIds: ["a", "b"] }),
    ).toEqual(["a", "b"]);
  });
});

describe("pinsInView", () => {
  it("filters by the unexpanded bounds and keeps order", () => {
    expect(pinsInView(pins, bounds).map((p) => p.id)).toEqual(["cheap", "pricey", "call"]);
    expect(pinsInView(pins, null)).toEqual([]);
  });
});

describe("computeTabCounts", () => {
  it("counts pins in view, favorite ids and the no-location total", () => {
    expect(
      computeTabCounts({
        pins,
        bounds,
        favoriteIds: ["out", "unknown", "out"],
        noLocationTotal: 4,
      }),
    ).toEqual({ map: 3, favorites: 2, nolocation: 4 });
    expect(
      computeTabCounts({ pins, bounds: null, favoriteIds: [], noLocationTotal: null }),
    ).toEqual({ map: 0, favorites: 0, nolocation: 0 });
  });
});

describe("list rows", () => {
  it("uses two columns from 320px and before the first measurement", () => {
    expect(listColumns(0)).toBe(2);
    expect(listColumns(404)).toBe(2);
    expect(listColumns(320)).toBe(2);
    expect(listColumns(319)).toBe(1);
  });

  it("chunks items into rows, the last one possibly shorter", () => {
    expect(chunkRows(["a", "b", "c", "d", "e"], 2)).toEqual([["a", "b"], ["c", "d"], ["e"]]);
    expect(chunkRows(["a", "b"], 1)).toEqual([["a"], ["b"]]);
    expect(chunkRows([], 2)).toEqual([]);
  });

  it("finds the row of an id", () => {
    const items = ["a", "b", "c", "d", "e"].map((id) => ({ id, kept: null, pin: null }));
    expect(rowIndexOf(items, "a", 2)).toBe(0);
    expect(rowIndexOf(items, "d", 2)).toBe(1);
    expect(rowIndexOf(items, "e", 2)).toBe(2);
    expect(rowIndexOf(items, "e", 1)).toBe(4);
    expect(rowIndexOf(items, "zz", 2)).toBe(-1);
  });
});

const state = (input: Partial<Parameters<typeof mapEmptyState>[0]>) =>
  mapEmptyState({
    search: DEFAULT_SEARCH,
    modeHasPrices: true,
    total: 10,
    noLocationTotal: 0,
    ...input,
  });

describe("mapEmptyState", () => {
  it("offers Per month when the selection has nothing priced in this mode", () => {
    expect(
      state({ search: { ...DEFAULT_SEARCH, sources: ["propertyhub"] }, modeHasPrices: false }),
    ).toEqual({ text: "No propertyhub listing has a daily price.", switchTo: "month" });
    expect(
      state({
        search: { ...DEFAULT_SEARCH, mode: "short", types: ["condo", "house"] },
        modeHasPrices: false,
      }),
    ).toEqual({ text: "No condo/house listing has a short-contract price.", switchTo: "month" });
    expect(
      state({
        search: { ...DEFAULT_SEARCH, mode: "month", types: ["business"], sources: ["renthub"] },
        modeHasPrices: false,
      }),
    ).toEqual({ text: "No renthub business listing has a monthly price.", switchTo: null });
  });

  it("says when nothing on the whole map matches", () => {
    expect(state({ total: 0 })).toEqual({
      text: "Nothing on the map matches the filters. Raise the max price.",
      switchTo: null,
    });
    expect(state({ total: 0, noLocationTotal: 3 }).text).toContain(
      "3 without a location are in the No location tab.",
    );
  });

  it("otherwise blames the area (also while totals are unknown)", () => {
    const area = { text: "Nothing in this area. Zoom out or raise the max price.", switchTo: null };
    expect(state({})).toEqual(area);
    expect(state({ modeHasPrices: null, total: null, noLocationTotal: null })).toEqual(area);
  });
});
