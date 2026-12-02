import type { VercelConfig } from "@vercel/config/v1";

export const config: VercelConfig = {
  framework: "nextjs",
  regions: ["sin1"],
  // Daily incremental refresh at 20:00 UTC = 03:00 Bangkok (Hobby: once a day, within the hour).
  crons: [{ path: "/api/cron/refresh", schedule: "0 20 * * *" }],
};
