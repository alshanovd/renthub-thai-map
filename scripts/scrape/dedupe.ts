/**
 * Duplicate grouping: the same rental listed on several sources becomes one group, so the UI can
 * show one card with a source toggle. `listings.group_id` is null for a standalone listing and
 * the canonical listing's id for every member of a group (the canonical one included).
 *
 * The matching is the pure `findDuplicateGroups`; `assignDuplicateGroups` only reads the active
 * rows and writes the result. The full scrape (`index.ts`) and the refresh call it after their
 * writes.
 */
import { and, isNotNull, isNull, sql, type SQL } from "drizzle-orm";

import type { Db } from "@/lib/db/client";
import { listings, type ListingSource } from "@/lib/db/schema";

export interface DuplicateGroupsResult {
  /** Groups with at least two listings. */
  groups: number;
  /** Listings that belong to a group. */
  listings: number;
}

/** The fields the matching reads. */
export interface DedupeRow {
  id: string;
  source: ListingSource;
  name: string;
  title: string | null;
  lat: number;
  lng: number;
  monthlyMin: number | null;
  firstSeenAt: Date;
}

/** Candidates must be at most this far apart. */
export const MAX_DISTANCE_M = 80;
/** Without a name match, listings this close with near-equal monthly prices still match. */
export const PRICE_MATCH_DISTANCE_M = 25;
/** Relative difference of monthly prices allowed by the price rule (5%). */
export const PRICE_TOLERANCE = 0.05;
/** Minimum Jaccard similarity of the name tokens. */
export const MIN_JACCARD = 0.5;
/** A name contained in the other must be at least this long (letters/digits, no spaces). */
export const MIN_CONTAINED_LENGTH = 5;
/**
 * ...and cover at least this share of the longer one, so a place name ("Suan Dok", "Night
 * Bazaar", "San Sai") inside another building's name or a house title is not a match.
 */
export const MIN_CONTAINED_SHARE = 0.7;
/** Name matches are rejected when both monthly prices are known and differ by more than this. */
export const MAX_NAME_PRICE_RATIO = 2;
/** Spelling variants ("Viangping" / "Vien Ping"): edit similarity of the joined names. */
export const MIN_EDIT_SIMILARITY = 0.85;
/** Joined names must be at least this long for the edit-similarity rule. */
export const MIN_EDIT_LENGTH = 8;

/** Spelling variants mapped to one form. */
const SYNONYMS: Readonly<Record<string, string>> = {
  resident: "residence",
  residences: "residence",
  residense: "residence",
  residents: "residence",
  mansions: "mansion",
  ban: "baan",
  mueang: "muang",
};

/** Generic words that say nothing about which building it is. */
const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "apartment",
  "apartments",
  "apartement",
  "appartment",
  "at",
  "by",
  "chiang",
  "chiangmai",
  "cm",
  "cnx",
  "condo",
  "condominium",
  "condos",
  "daily",
  "for",
  "in",
  "mai",
  "monthly",
  "near",
  "of",
  "rent",
  "rental",
  "room",
  "rooms",
  "the",
]);

/** Thai generic words (Thai has no spaces, so they are cut out of each token). */
const THAI_STOP_WORDS = [
  "อพาร์ทเม้นท์",
  "อพาร์ทเมนท์",
  "อพาร์ตเมนต์",
  "อพาร์ทเมนต์",
  "คอนโดมิเนียม",
  "คอนโด",
  "ให้เช่า",
  "ห้องพัก",
  "ห้อง",
  "รายวัน",
  "รายเดือน",
  "เชียงใหม่",
];

const THAI_RE = /[฀-๿]/;

/**
 * Name → comparable tokens: lowercased, accents and punctuation removed, generic words
 * ("apartment", "condo", "for rent", "room", "chiang mai", and their Thai forms) dropped.
 */
export function nameTokens(name: string | null | undefined): string[] {
  if (!name) return [];
  const lowered = name.normalize("NFKC").toLowerCase();
  const tokens: string[] = [];
  for (const raw of lowered.split(/[^\p{L}\p{N}\p{M}]+/u)) {
    if (!raw) continue;
    let token = raw;
    if (THAI_RE.test(token)) {
      for (const word of THAI_STOP_WORDS) token = token.split(word).join("");
    } else {
      token = token.normalize("NFD").replace(/\p{M}/gu, "");
    }
    token = SYNONYMS[token] ?? token;
    if (token && !STOP_WORDS.has(token)) tokens.push(token);
  }
  return tokens;
}

export function jaccard(a: readonly string[], b: readonly string[]): number {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const token of setA) if (setB.has(token)) shared++;
  return shared / (setA.size + setB.size - shared);
}

/** Levenshtein distance (small strings only). */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * Similar names: Jaccard ≥ 0.5, one name (spaces removed) containing most of the other, or the
 * two spelled almost the same (edit similarity ≥ 0.85).
 */
export function namesMatch(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  if (jaccard(a, b) >= MIN_JACCARD) return true;
  const joinedA = a.join("");
  const joinedB = b.join("");
  const [shorter, longer] =
    joinedA.length <= joinedB.length ? [joinedA, joinedB] : [joinedB, joinedA];
  if (
    shorter.length >= MIN_CONTAINED_LENGTH &&
    shorter.length >= longer.length * MIN_CONTAINED_SHARE &&
    longer.includes(shorter)
  ) {
    return true;
  }
  if (shorter.length < MIN_EDIT_LENGTH) return false;
  return 1 - editDistance(shorter, longer) / longer.length >= MIN_EDIT_SIMILARITY;
}

const EARTH_RADIUS_M = 6_371_000;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in meters. */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Monthly prices within 5% of each other (both must be known). */
export function pricesMatch(a: number | null, b: number | null): boolean {
  if (a === null || b === null || a <= 0 || b <= 0) return false;
  return Math.abs(a - b) / Math.max(a, b) <= PRICE_TOLERANCE;
}

/** Both monthly prices known and more than 2x apart: not the same rental, whatever the name. */
export function pricesConflict(a: number | null, b: number | null): boolean {
  if (a === null || b === null || a <= 0 || b <= 0) return false;
  return Math.max(a, b) / Math.min(a, b) > MAX_NAME_PRICE_RATIO;
}

export interface DuplicatePair {
  a: string;
  b: string;
  distanceM: number;
  reason: "name" | "price";
}

export interface DuplicateGroup {
  /** The renthub member if any, else the earliest `firstSeenAt`. */
  canonicalId: string;
  /** Every member, the canonical one included, sorted by id. */
  memberIds: string[];
}

/**
 * Matching pairs of listings from different sources within 80 m: similar names (`namesMatch`)
 * unless their monthly prices are more than 2x apart, or (within 25 m) monthly prices within 5%.
 * Precision over recall: a false merge is worse than a missed one.
 */
export function findDuplicatePairs(rows: readonly DedupeRow[]): DuplicatePair[] {
  const prepared = rows
    .map((row) => ({ row, names: [nameTokens(row.name)] }))
    .toSorted((x, y) => x.row.lat - y.row.lat);
  // 80 m in latitude degrees (one degree ≈ 111 km), with some slack.
  const maxDLat = (MAX_DISTANCE_M / 111_000) * 1.01;
  const pairs: DuplicatePair[] = [];
  for (let i = 0; i < prepared.length; i++) {
    const x = prepared[i]!;
    for (let j = i + 1; j < prepared.length; j++) {
      const y = prepared[j]!;
      if (y.row.lat - x.row.lat > maxDLat) break;
      if (x.row.source === y.row.source) continue;
      const d = distanceM(x.row, y.row);
      if (d > MAX_DISTANCE_M) continue;
      const nameMatch =
        !pricesConflict(x.row.monthlyMin, y.row.monthlyMin) &&
        x.names.some((a) => y.names.some((b) => namesMatch(a, b)));
      const priceMatch =
        !nameMatch &&
        d <= PRICE_MATCH_DISTANCE_M &&
        pricesMatch(x.row.monthlyMin, y.row.monthlyMin);
      if (!nameMatch && !priceMatch) continue;
      const [a, b] = x.row.id < y.row.id ? [x.row.id, y.row.id] : [y.row.id, x.row.id];
      pairs.push({ a, b, distanceM: Math.round(d), reason: nameMatch ? "name" : "price" });
    }
  }
  return pairs;
}

/** Union-find over `pairs`; each group's canonical id is the renthub member, else the oldest. */
export function groupPairs(
  rows: readonly DedupeRow[],
  pairs: readonly DuplicatePair[],
): DuplicateGroup[] {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root)!;
    let node = id;
    while (node !== root) {
      const next = parent.get(node)!;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  for (const { a, b } of pairs) {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  }

  const byId = new Map(rows.map((row) => [row.id, row]));
  const members = new Map<string, DedupeRow[]>();
  for (const id of parent.keys()) {
    const row = byId.get(id);
    if (!row) continue;
    const root = find(id);
    members.set(root, [...(members.get(root) ?? []), row]);
  }

  const rank = (row: DedupeRow) => (row.source === "renthub" ? 0 : 1);
  return [...members.values()]
    .filter((group) => group.length >= 2)
    .map((group) => {
      const canonical = group.toSorted(
        (x, y) =>
          rank(x) - rank(y) ||
          x.firstSeenAt.getTime() - y.firstSeenAt.getTime() ||
          (x.id < y.id ? -1 : 1),
      )[0]!;
      return {
        canonicalId: canonical.id,
        memberIds: group.map((row) => row.id).toSorted(),
      };
    })
    .toSorted((x, y) => (x.canonicalId < y.canonicalId ? -1 : 1));
}

/** Duplicate groups among `rows` (active listings with a location). */
export function findDuplicateGroups(rows: readonly DedupeRow[]): DuplicateGroup[] {
  return groupPairs(rows, findDuplicatePairs(rows));
}

/** `array['a', 'b']::text[]` (a drizzle array param would expand to a `($1, $2)` list). */
const textArray = (values: readonly string[]): SQL =>
  sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;

/**
 * Recomputes every duplicate group from the active rows with a location and writes `group_id`:
 * the canonical id for each member, null for every other row (soft-deleted ones included).
 */
export async function assignDuplicateGroups(db: Db): Promise<DuplicateGroupsResult> {
  const rows: DedupeRow[] = await db
    .select({
      id: listings.id,
      source: listings.source,
      name: listings.name,
      title: listings.title,
      lat: sql<number>`${listings.lat}`,
      lng: sql<number>`${listings.lng}`,
      monthlyMin: listings.monthlyMin,
      firstSeenAt: listings.firstSeenAt,
    })
    .from(listings)
    .where(and(isNull(listings.deletedAt), isNotNull(listings.lat), isNotNull(listings.lng)));

  const groups = findDuplicateGroups(rows);
  const ids = groups.flatMap((group) => group.memberIds);
  const groupIds = groups.flatMap((group) => group.memberIds.map(() => group.canonicalId));

  // One statement (atomic on its own): the new group of every member, null for every other
  // row that has one; rows whose group is unchanged are not touched.
  await db.execute(sql`
    update ${listings} set group_id = v.gid
    from (
      select l.id, g.gid
      from ${listings} l
      left join unnest(${textArray(ids)}, ${textArray(groupIds)}) as g(id, gid) on g.id = l.id
      where l.group_id is not null or g.gid is not null
    ) v
    where ${listings}.id = v.id and ${listings}.group_id is distinct from v.gid`);
  return { groups: groups.length, listings: ids.length };
}
