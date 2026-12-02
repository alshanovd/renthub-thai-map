import { describe, expect, it } from "vitest";

import { formatDuration, parseCliArgs, UsageError } from "./index";
import { SOURCES } from "./sources";

const planKeys = (argv: string[]) =>
  parseCliArgs(argv).plan.map((p) => [p.source.name, p.searches.map((s) => s.key)]);

describe("parseCliArgs", () => {
  it("has the documented defaults", () => {
    expect(parseCliArgs([])).toEqual({
      limit: undefined,
      maxAgeHours: 12,
      offline: false,
      dryRun: false,
      concurrency: 2,
      plan: SOURCES.map((source) => ({ source, searches: [...source.searches] })),
      refresh: false,
      budgetSeconds: 240,
      help: false,
    });
    expect(planKeys([])).toContainEqual(["renthub", ["daily", "monthly", "short"]]);
  });

  it("parses every flag", () => {
    const options = parseCliArgs([
      "--limit",
      "5",
      "--max-age",
      "0.5",
      "--offline",
      "--dry-run",
      "--concurrency=3",
      "--source",
      "renthub",
      "--search",
      "daily",
      "--help",
    ]);
    expect(options).toMatchObject({
      limit: 5,
      maxAgeHours: 0.5,
      offline: true,
      dryRun: true,
      concurrency: 3,
      help: true,
    });
    expect(planKeys(["--search", "daily"])).toEqual([["renthub", ["daily"]]]);
  });

  it("accepts repeated and comma-separated --search / --source values", () => {
    expect(planKeys(["--search", "short,daily"])).toEqual([["renthub", ["daily", "short"]]]);
    expect(planKeys(["--search", "monthly", "--search", "short"])).toEqual([
      ["renthub", ["monthly", "short"]],
    ]);
    expect(planKeys(["--source", "renthub,renthub"])).toEqual([
      ["renthub", ["daily", "monthly", "short"]],
    ]);
  });

  it("rejects bad values and unknown flags", () => {
    expect(() => parseCliArgs(["--limit", "0"])).toThrow(UsageError);
    expect(() => parseCliArgs(["--limit", "abc"])).toThrow(UsageError);
    expect(() => parseCliArgs(["--concurrency", "1.5"])).toThrow(UsageError);
    expect(() => parseCliArgs(["--search", "weekly"])).toThrow(/unknown --search/);
    expect(() => parseCliArgs(["--source", "airbnb"])).toThrow(/unknown --source/);
    expect(() => parseCliArgs(["--nope"])).toThrow(UsageError);
  });

  it("parses --refresh and --budget", () => {
    expect(parseCliArgs(["--refresh", "--budget", "60"])).toMatchObject({
      refresh: true,
      budgetSeconds: 60,
    });
    expect(parseCliArgs(["--refresh", "--source", "renthub"]).refresh).toBe(true);
    expect(() => parseCliArgs(["--budget", "60"])).toThrow(/only applies to --refresh/);
    expect(() => parseCliArgs(["--refresh", "--budget", "0"])).toThrow(UsageError);
    expect(() => parseCliArgs(["--refresh", "--search", "daily"])).toThrow(/--search/);
    expect(() => parseCliArgs(["--refresh", "--limit", "5", "--dry-run"])).toThrow(
      /--limit, --dry-run/,
    );
  });
});

describe("formatDuration", () => {
  it("formats minutes and seconds", () => {
    expect(formatDuration(4_000)).toBe("4s");
    expect(formatDuration(252_000)).toBe("4m12s");
  });
});
