# renthub-thai-map

Map + list of Chiang Mai rentals (daily, monthly, short-contract; apartments, hotels, condos, houses) scraped from renthub.in.th and propertyhub.in.th.

**Stack:** pnpm, Node 24, ESM, TypeScript strict · Next.js 16 App Router, React 19, Tailwind v4,
shadcn/ui · Neon Postgres + Drizzle ORM (neon-http) · `@vis.gl/react-google-maps` · zustand, nuqs ·
zod · vitest · oxlint + oxfmt · Vercel Hobby (region `sin1`).

**Commands**

- `pnpm check`: typecheck, lint, format check, tests, build. Must pass before every commit.
- `pnpm dev` / `pnpm format` / `pnpm test`
- `pnpm scrape --help`: local scraper (reads `.env.local`).
- `pnpm db:generate` then `pnpm db:migrate`: the only way to change the DB schema.
- `pnpm perf:measure [--url …] [--runs 3] [--json out.json]`: memory harness (installed Chrome via
  playwright-core). Measure `pnpm build && pnpm start` or production, never `pnpm dev`.

**Rules**

- Images are hotlinked from `https://bcdn.renthub.in.th` and `https://bcdn.propertyhub.in.th`
  (`CDN_BASES` in `lib/images.ts`), never stored or proxied. Use plain `<img>`, not `next/image`.
- Owner contacts live in `listings.contacts` (`ListingContacts`), taken only from each source's
  structured contact field (renthub `contactInformation`) via `normalizeContacts` in
  `scripts/scrape/shared/contacts.ts`; the scraper and the daily cron refresh them. Contacts in
  free text (description, names, captions) stay replaced with `[contact removed]` by
  `redactContacts` (`scripts/scrape/shared/redact.ts`). `description` is the source's raw HTML.
  Logs, tests and fixtures carry counts and fake values (`0800000000`, `owner@example.com`) only.
- Favorites are one shared list for every visitor: table `favorites` (no identity, no FK), API
  `app/api/favorites` (`GET`, `PUT {id}`, `DELETE ?id=`), never cached; client in `lib/favorites.ts`.
- Schema changes only through drizzle-kit migrations in `drizzle/`.
- Never load a whole scraped payload into context; use `jq` to extract fragments.
- Never print or commit secrets; only `.env.example` is committed.

**Where things live**

- `app/`: routes and API handlers (`app/api/*`) · `components/{top-bar,map,list,viewer,ui}`
- `lib/db/`: Drizzle schema + client · `lib/listings/`: queries, types, filters, formatting
- Data API: `app/api/{pins,listings,listings/no-location}` → `lib/listings/api-query.ts` (cached,
  tag `listings`), SQL in `api-sql.ts`, shared param parsing in `api-params.ts`. One entry per
  duplicate group (`group_id`); `lib/listings/filter.ts` is the client mirror of the SQL filter.
- Client data: `/` is a static shell with no listing data. `lib/api-client.ts` (fetchers + batching
  card loader), `lib/queries.ts` (TanStack Query hooks: `usePins`, `useCard`, `useCards`,
  `useNoLocation`), `components/providers.tsx` (QueryClient). Loaders: `components/ui-ext/`
  (`Spinner`, `LazyImage` for every lazily loaded photo).
- `scripts/scrape/`: scraper. `index.ts` CLI → `pipeline.ts` (source-agnostic collect/fetch) →
  `persist.ts`; each site is a `Source` (`sources/types.ts`) under `sources/<name>/` (client,
  zod schemas, mapping, searches), registered in `sources/index.ts`; shared helpers in `shared/`
- `drizzle/`: generated migrations · `drizzle.config.ts`

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
