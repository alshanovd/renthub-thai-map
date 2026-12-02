/** The cron route's auth and wiring, with the refresh and Next's cache functions mocked. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => ({
  runRefresh: vi.fn(),
  formatRefreshSummary: vi.fn(() => "summary"),
  describeError: vi.fn(() => "boom"),
}));
vi.mock("@/scripts/scrape/refresh", () => refresh);

const cache = vi.hoisted(() => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/cache", () => cache);

const { GET, maxDuration } = await import("./route");

const SECRET = "test-cron-secret";
const call = (authorization?: string) =>
  GET(
    new Request("http://localhost/api/cron/refresh", {
      headers: authorization === undefined ? {} : { authorization },
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  refresh.runRefresh.mockResolvedValue({ status: "success", changed: true, partial: false });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/cron/refresh", () => {
  it("rejects a missing or wrong Authorization header", async () => {
    for (const header of [undefined, "", SECRET, `Bearer ${SECRET}x`, "Bearer wrong"]) {
      const res = await call(header);
      expect(res.status).toBe(401);
    }
    expect(refresh.runRefresh).not.toHaveBeenCalled();
  });

  it("rejects everything when CRON_SECRET is not set", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(401);
    expect(refresh.runRefresh).not.toHaveBeenCalled();
  });

  it("runs the refresh with a 240 s budget and no disk cache, then revalidates", async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "success" });
    expect(refresh.runRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ budgetMs: 240_000, cache: null }),
    );
    expect(cache.revalidateTag).toHaveBeenCalledWith("listings", { expire: 0 });
    expect(cache.revalidatePath).toHaveBeenCalledWith("/");
    expect(maxDuration).toBe(300);
  });

  it("does not revalidate when busy", async () => {
    refresh.runRefresh.mockResolvedValue({ status: "busy", runningRunId: 7, runningSince: "x" });
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(cache.revalidateTag).not.toHaveBeenCalled();
  });

  it("answers 500 without details when the refresh throws", async () => {
    refresh.runRefresh.mockRejectedValue(new Error("secret sql"));
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "refresh failed" });
  });
});
