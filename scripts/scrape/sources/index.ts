/**
 * Registered sources. Plan 18 adds propertyhub here (one line). Search keys are unique across
 * every source, so `--search <key>` needs no source prefix.
 */
import { renthubSource } from "./renthub";
import type { SearchDef, SourceDefinition } from "./types";

export const SOURCES: readonly SourceDefinition[] = [renthubSource];

export function findSource(name: string): SourceDefinition | undefined {
  return SOURCES.find((source) => source.name === name);
}

/** The source that owns a search key. */
export function findSearch(
  key: string,
  sources: readonly SourceDefinition[] = SOURCES,
): { source: SourceDefinition; search: SearchDef } | undefined {
  for (const source of sources) {
    const search = source.searches.find((s) => s.key === key);
    if (search) return { source, search };
  }
  return undefined;
}

export const allSearchKeys = (sources: readonly SourceDefinition[] = SOURCES) =>
  sources.flatMap((source) => source.searches.map((search) => search.key));
