import { timingSafeEqual } from "node:crypto";

import { revalidatePath, revalidateTag } from "next/cache";

import { LISTINGS_TAG } from "@/lib/listings/query";
import { describeError, formatRefreshSummary, runRefresh } from "@/scripts/scrape/refresh";

/** Vercel Hobby's ceiling; the refresh stops starting requests after `BUDGET_MS`. */
export const maxDuration = 300;

/** Leaves a minute for in-flight requests, the upserts and the run bookkeeping. */
const BUDGET_MS = 240_000;

function authorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Daily incremental refresh, called by Vercel Cron (`vercel.ts`) with
 * `Authorization: Bearer $CRON_SECRET`. Reading the header keeps the handler dynamic.
 */
export async function GET(request: Request): Promise<Response> {
  if (!authorized(request.headers.get("authorization"))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const summary = await runRefresh({
      budgetMs: BUDGET_MS,
      cache: null,
      log: (line) => console.log(line),
    });
    console.log(`[refresh] ${formatRefreshSummary(summary)}`);
    if (summary.status === "busy") return Response.json(summary);
    // A successful run also moves the "Updated" stamp, which is cached under the same tag.
    if (summary.status === "success" || summary.changed) {
      revalidateTag(LISTINGS_TAG, { expire: 0 });
      revalidatePath("/");
    }
    return Response.json(summary, { status: summary.status === "success" ? 200 : 500 });
  } catch (error) {
    console.error(`[refresh] FAILED: ${describeError(error)}`);
    return Response.json({ error: "refresh failed" }, { status: 500 });
  }
}
