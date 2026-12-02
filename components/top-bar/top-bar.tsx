"use client";

import { useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  allSources,
  allTypes,
  LISTING_SOURCES,
  type ListingSource,
  normalizeTypes,
  SOURCE_LABELS,
  TYPE_KEYS,
  TYPE_LABELS,
} from "@/lib/listings/facets";
import { DEFAULT_SEARCH, matchesSearch, type Search, type SortOrder } from "@/lib/listings/filter";
import type { PriceMode } from "@/lib/listings/types";
import { cachedCard } from "@/lib/queries";
import {
  isDefaultSearch,
  PRICE_MODES,
  PRICE_RANGE,
  SORT_ORDERS,
  useAppliedSearch,
} from "@/lib/search-params";
import { useMapUi } from "@/lib/store";

import { StatusText } from "./status-text";

const SORT_LABELS: Record<SortOrder, string> = {
  "price-asc": "Price: low to high",
  "price-desc": "Price: high to low",
  updated: "Recently updated",
};

/** Toggle labels: full from `md`, short on phones (the toggle shares the bar with the logo). */
const MODE_LABELS: Record<PriceMode, { full: string; short: string }> = {
  day: { full: "Per day", short: "Day" },
  month: { full: "Per month", short: "Month" },
  short: { full: "Short contract", short: "Short" },
};

/** Drawer description of each mode's prices. */
const MODE_PRICES: Record<PriceMode, string> = {
  day: "Daily",
  month: "Monthly",
  short: "Short contract (per month)",
};

/** Source toggle value for "both sources". */
const BOTH = "both";

const intFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const isMode = (value: string): value is PriceMode =>
  (PRICE_MODES as readonly string[]).includes(value);
const isSort = (value: string): value is SortOrder =>
  (SORT_ORDERS as readonly string[]).includes(value);
const isSource = (value: string): value is ListingSource =>
  (LISTING_SOURCES as readonly string[]).includes(value);

/** `Max ฿800 / day`, `Max ฿15,000 / mo`, `Max ฿3,000+ / day` (no limit). */
function maxLabel(mode: PriceMode, max: number): string {
  const value =
    max === Number.POSITIVE_INFINITY
      ? `${intFormat.format(PRICE_RANGE[mode].max)}+`
      : intFormat.format(max);
  return `Max ฿${value} / ${mode === "day" ? "day" : "mo"}`;
}

/** `All types`, `Condo`, `Condo, House`, `3 types`. */
function typesLabel(types: Search["types"]): string {
  if (allTypes(types)) return "All types";
  if (types.length <= 2) return types.map((key) => TYPE_LABELS[key]).join(", ");
  return `${String(types.length)} types`;
}

/**
 * Search controls. Every control applies at once (there is no Search button): the slider on
 * release (pointer up or a keyboard step, not while dragging), the mode toggle, the
 * call-for-price switch, the type and source filters and sort on change. The applied search
 * lives in the URL.
 *
 * Under `md` the bar collapses (CSS) to the logo, the mode toggle and a "Filters" button that
 * opens a drawer with the same slider, switch, type and source filters and sort.
 */
export function TopBar() {
  const [applied, setApplied] = useAppliedSearch();
  const queryClient = useQueryClient();
  const callId = useId();
  const drawerCallId = useId();

  /**
   * Applies a search; keeps the selection only if it still passes the new filter, judged on its
   * cached card. A selection whose card isn't loaded yet is kept.
   */
  const apply = (next: Search) => {
    setApplied(next);
    const { selectedId, select } = useMapUi.getState();
    if (selectedId === null) return;
    const listing = cachedCard(queryClient, selectedId);
    if (listing === undefined) return;
    if (listing === null || listing.deleted || !matchesSearch(listing, next)) select(null, null);
  };

  const onModeChange = (value: string) => {
    if (!isMode(value) || value === applied.mode) return;
    apply({ ...applied, mode: value, max: PRICE_RANGE[value].default });
  };

  const resetButton = (className?: string) =>
    isDefaultSearch(applied) ? null : (
      <Button size="sm" variant="ghost" onClick={() => apply(DEFAULT_SEARCH)} className={className}>
        Reset
      </Button>
    );

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 md:gap-4 md:px-4">
      <Logo className="md:mr-2" />

      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        spacing={0}
        value={applied.mode}
        onValueChange={onModeChange}
        aria-label="Price mode"
        className="shrink-0"
      >
        {PRICE_MODES.map((mode) => (
          <ToggleGroupItem key={mode} value={mode} className="px-3 max-md:px-2.5">
            <span className="md:hidden">{MODE_LABELS[mode].short}</span>
            <span className="max-md:hidden">{MODE_LABELS[mode].full}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <MaxSlider applied={applied} apply={apply} className="w-40 max-md:hidden" />

      <CallSwitch id={callId} applied={applied} apply={apply} className="max-md:hidden" />

      <TypeMenu applied={applied} apply={apply} className="max-md:hidden" />

      <SourceToggle applied={applied} apply={apply} className="max-md:hidden" />

      {resetButton("max-md:hidden")}

      <SortSelect applied={applied} setApplied={setApplied} className="max-md:hidden" />

      <StatusText className="ml-auto max-md:hidden" />

      <Drawer>
        <DrawerTrigger asChild>
          <Button size="sm" variant="outline" className="relative ml-auto md:hidden">
            <SlidersHorizontal aria-hidden />
            Filters
            {isDefaultSearch(applied) ? null : (
              <span
                aria-label="(active)"
                className="absolute -top-1 -right-1 size-2.5 rounded-full bg-brand ring-2 ring-background"
              />
            )}
          </Button>
        </DrawerTrigger>
        <DrawerContent>
          <DrawerHeader className="pb-2">
            <DrawerTitle>Filters</DrawerTitle>
            <DrawerDescription>
              {MODE_PRICES[applied.mode]} prices. Switch the mode in the top bar.
            </DrawerDescription>
          </DrawerHeader>
          <div className="flex flex-col gap-5 px-4 py-2">
            <MaxSlider applied={applied} apply={apply} />
            <CallSwitch id={drawerCallId} applied={applied} apply={apply} />
            <div className="flex flex-col gap-2">
              <span className="text-sm">Type</span>
              <TypeChips applied={applied} apply={apply} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm">Source</span>
              <SourceToggle applied={applied} apply={apply} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm">Sort</span>
              <SortSelect applied={applied} setApplied={setApplied} />
            </div>
          </div>
          <DrawerFooter className="flex-row">
            {resetButton("h-9 flex-1")}
            <DrawerClose asChild>
              <Button size="sm" variant="outline" className="h-9 flex-1">
                Done
              </Button>
            </DrawerClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    </header>
  );
}

type ControlProps = {
  applied: Search;
  apply: (search: Search) => void;
  className?: string;
};

/**
 * `Max ฿800 / day` label and the slider for the applied mode. While dragging only the label and
 * thumb follow (`live`); the search is applied once, on release. `live` remembers the search it
 * was made against, so it's dropped as soon as a search applies.
 *
 * A pointer drag is committed from `lostPointerCapture` with the last value seen in
 * `onValueChange`, not from Radix's `onValueCommit`: that one compares against a render-time
 * copy of the value, which lags behind a fast release (pointermove updates aren't rendered
 * synchronously) and never fires inside the vaul drawer. `onValueCommit` still handles the
 * keyboard (it passes the new value directly).
 */
function MaxSlider({ applied, apply, className }: ControlProps) {
  const { mode } = applied;
  const range = PRICE_RANGE[mode];
  const [live, setLive] = useState<{ value: number; base: Search } | null>(null);
  const pointer = useRef<{ latest: number | null } | null>(null);
  const toMax = (value: number) => (value >= range.max ? Number.POSITIVE_INFINITY : value);
  const commit = (value: number) => apply({ ...applied, max: toMax(value) });
  const max = live?.base === applied ? toMax(live.value) : applied.max;
  return (
    <div className={cn("flex shrink-0 flex-col gap-1.5", className)}>
      <span className="text-xs font-medium tabular-nums">{maxLabel(mode, max)}</span>
      <Slider
        min={range.min}
        max={range.max}
        step={range.step}
        value={[max === Number.POSITIVE_INFINITY ? range.max : max]}
        onPointerDown={() => {
          pointer.current = { latest: null };
        }}
        onLostPointerCapture={() => {
          const latest = pointer.current?.latest ?? null;
          pointer.current = null;
          if (latest !== null) commit(latest);
        }}
        onValueChange={([value]) => {
          if (value === undefined) return;
          if (pointer.current) pointer.current.latest = value;
          setLive({ value, base: applied });
        }}
        onValueCommit={([value]) => {
          if (value !== undefined && !pointer.current) commit(value);
        }}
        aria-label="Maximum price"
        data-vaul-no-drag
      />
    </div>
  );
}

function CallSwitch({ id, applied, apply, className }: ControlProps & { id: string }) {
  return (
    <div className={cn("flex shrink-0 items-center gap-2", className)}>
      <Switch
        id={id}
        size="sm"
        checked={applied.call}
        onCheckedChange={(call) => apply({ ...applied, call })}
      />
      <label htmlFor={id} className="text-sm whitespace-nowrap">
        Include call-for-price
      </label>
    </div>
  );
}

/** Applies a type selection; unchecking the last type is ignored (an empty filter shows nothing). */
const applyTypes = (applied: Search, apply: (search: Search) => void, values: string[]) => {
  const picked = TYPE_KEYS.filter((key) => values.includes(key));
  if (picked.length > 0) apply({ ...applied, types: normalizeTypes(picked) });
};

/** Desktop: a "Type" dropdown with a checkbox per property type (stays open while toggling). */
function TypeMenu({ applied, apply, className }: ControlProps) {
  const active = !allTypes(applied.types);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          className={cn("shrink-0", active && "border-brand text-brand", className)}
          aria-label={`Property type: ${typesLabel(applied.types)}`}
        >
          {typesLabel(applied.types)}
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44">
        <DropdownMenuLabel>Property type</DropdownMenuLabel>
        {TYPE_KEYS.map((key) => {
          const checked = applied.types.includes(key);
          return (
            <DropdownMenuCheckboxItem
              key={key}
              checked={checked}
              disabled={checked && applied.types.length === 1}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(next) =>
                applyTypes(
                  applied,
                  apply,
                  next ? [...applied.types, key] : applied.types.filter((type) => type !== key),
                )
              }
            >
              {TYPE_LABELS[key]}
            </DropdownMenuCheckboxItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!active}
          onSelect={() => apply({ ...applied, types: TYPE_KEYS })}
        >
          All types
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Mobile drawer: the property types as toggle chips (at least one stays on). */
function TypeChips({ applied, apply }: ControlProps) {
  return (
    <ToggleGroup
      type="multiple"
      variant="outline"
      size="sm"
      spacing={1}
      value={[...applied.types]}
      onValueChange={(values) => applyTypes(applied, apply, values)}
      aria-label="Property type"
      className="flex-wrap"
    >
      {TYPE_KEYS.map((key) => (
        <ToggleGroupItem
          key={key}
          value={key}
          className="px-2.5 text-muted-foreground data-[state=on]:border-foreground/30 data-[state=on]:text-foreground"
        >
          {TYPE_LABELS[key]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Both | renthub | propertyhub. */
function SourceToggle({ applied, apply, className }: ControlProps) {
  const value = allSources(applied.sources) ? BOTH : applied.sources[0];
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      value={value}
      onValueChange={(next) => {
        if (next === BOTH) apply({ ...applied, sources: LISTING_SOURCES });
        else if (isSource(next)) apply({ ...applied, sources: [next] });
      }}
      aria-label="Source"
      className={cn("shrink-0", className)}
    >
      <ToggleGroupItem value={BOTH} className="px-2.5">
        Both
      </ToggleGroupItem>
      {LISTING_SOURCES.map((source) => (
        <ToggleGroupItem key={source} value={source} className="px-2.5">
          {SOURCE_LABELS[source]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Sort applies immediately. */
function SortSelect({
  applied,
  setApplied,
  className,
}: {
  applied: Search;
  setApplied: (search: Search) => void;
  className?: string;
}) {
  return (
    <Select
      value={applied.sort}
      onValueChange={(value) => {
        if (isSort(value)) setApplied({ ...applied, sort: value });
      }}
    >
      <SelectTrigger size="sm" aria-label="Sort" className={cn("shrink-0", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {SORT_ORDERS.map((sort) => (
          <SelectItem key={sort} value={sort}>
            {SORT_LABELS[sort]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
