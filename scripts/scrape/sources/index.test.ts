import { describe, expect, it } from "vitest";

import { allSearchKeys, findSearch, findSource, SOURCES } from "./index";

describe("source registry", () => {
  it("has unique source names and search keys", () => {
    const names = SOURCES.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    const keys = allSearchKeys();
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("registers renthub with daily, monthly and short", () => {
    expect(findSource("renthub")?.searches.map((s) => s.key)).toEqual([
      "daily",
      "monthly",
      "short",
    ]);
    expect(findSearch("short")?.source.name).toBe("renthub");
    expect(findSearch("weekly")).toBeUndefined();
  });
});
