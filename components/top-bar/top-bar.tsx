"use client";

import { cn } from "cn";
import { ChevronDown, Heart, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";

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
  SOURCE_LABELS,
  toggleType,
  TYPE_KEYS,
  TYPE_LABELS,
  type TypeKey,
  typePicked,
} from "@/lib/listings/facets";
import { DEFAULT_SEARCH, type Search, type SortOrder } from "@/lib/listings/filter";
import type { PriceMode } from "@/lib/listings/types";
import { useMapUi } from "@/lib/store";
import { isDefaultSearch, PRICE_MODES, PRICE_RANGE, SORT_ORDERS } from "@/lib/search-params";
import { useApplySearch } from "@/lib/use-apply-search";

import { StatusText } from "./status-text";

const SORT_LABELS: Record<SortOrder, string> = {
  "price-asc": "Price: low to high",
  "price-desc": "Price: high to low",
  updated: "Recently updated",
};

/**
 * Toggle labels: full from `2xl`, short below (on phones the toggle shares the bar with the
 * logo; from `md` to `2xl` with every desktop control).
 */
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
/** Source toggle value for the Favorites view (the list panel's Favorites tab). */
const FAVORITES = "favorites";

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
 * opens a drawer with the same slider, switch, type and source filters and sort. From `md` to
 * `2xl` the desktop bar is compact (short labels, no wordmark, narrower slider and gaps), and
 * the status block on the right shrinks and truncates rather than overlap the controls.
 */
export function TopBar() {
  // `apply` keeps the selection only if it still passes the new filter.
  const { applied, setApplied, apply, switchMode } = useApplySearch();
  const callId = useId();
  const drawerCallId = useId();

  const onModeChange = (value: string) => {
    if (isMode(value)) switchMode(value);
  };

  const resetButton = (className?: string) =>
    isDefaultSearch(applied) ? null : (
      <Button size="sm" variant="ghost" onClick={() => apply(DEFAULT_SEARCH)} className={className}>
        Reset
      </Button>
    );

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 md:px-4 2xl:gap-4">
      <Logo className="2xl:mr-2" />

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
            <span className="2xl:hidden">{MODE_LABELS[mode].short}</span>
            <span className="max-2xl:hidden">{MODE_LABELS[mode].full}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <MaxSlider applied={applied} apply={apply} className="w-32 max-md:hidden 2xl:w-40" />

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
        <span className="md:max-2xl:hidden">Include call-for-price</span>
        <span className="hidden md:max-2xl:inline">Call for price</span>
      </label>
    </div>
  );
}

/**
 * Desktop: a "Type" dropdown (stays open while picking). Click rule (`toggleType`, shared with
 * the mobile chips): with all types on, no type is checked and clicking one shows only it;
 * then clicks add or remove types, and unchecking the last one goes back to "All types". Each
 * row also has an "only" button, shown on hover or keyboard focus, that jumps to that type alone.
 */
function TypeMenu({ applied, apply, className }: ControlProps) {
  const all = allTypes(applied.types);
  const setTypes = (types: readonly TypeKey[]) => apply({ ...applied, types });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          className={cn("shrink-0", !all && "border-brand text-brand", className)}
          aria-label={`Property type: ${typesLabel(applied.types)}`}
        >
          {typesLabel(applied.types)}
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuLabel>Property type</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={all}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={() => setTypes(TYPE_KEYS)}
        >
          All types
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        {TYPE_KEYS.map((key) => {
          const onlyThis = applied.types.length === 1 && applied.types[0] === key;
          return (
            <div key={key} className="group/type flex items-center gap-0.5">
              <DropdownMenuCheckboxItem
                checked={typePicked(applied.types, key)}
                className="flex-1"
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={() => setTypes(toggleType(applied.types, key))}
              >
                {TYPE_LABELS[key]}
              </DropdownMenuCheckboxItem>
              <DropdownMenuItem
                aria-label={`Only ${TYPE_LABELS[key]}`}
                disabled={onlyThis}
                className={cn(
                  "px-1.5 text-xs font-medium text-muted-foreground opacity-0",
                  "group-hover/type:opacity-100 group-has-data-highlighted/type:opacity-100",
                  onlyThis && "invisible",
                )}
                onSelect={(event) => {
                  event.preventDefault();
                  setTypes([key]);
                }}
              >
                only
              </DropdownMenuItem>
            </div>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Mobile drawer: "All" and one chip per property type, filled when picked and outlined when
 * not. Same click rule as the desktop dropdown (`toggleType`): from "All", tapping a type shows
 * only it; then taps add or remove types; removing the last one (or tapping "All") shows all.
 */
function TypeChips({ applied, apply }: ControlProps) {
  const all = allTypes(applied.types);
  const setTypes = (types: readonly TypeKey[]) => apply({ ...applied, types });
  return (
    <div role="group" aria-label="Property type" className="flex flex-wrap gap-1.5">
      <TypeChip pressed={all} onClick={() => setTypes(TYPE_KEYS)}>
        All
      </TypeChip>
      {TYPE_KEYS.map((key) => (
        <TypeChip
          key={key}
          pressed={typePicked(applied.types, key)}
          onClick={() => setTypes(toggleType(applied.types, key))}
        >
          {TYPE_LABELS[key]}
        </TypeChip>
      ))}
    </div>
  );
}

function TypeChip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={pressed ? "default" : "outline"}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "rounded-full px-3",
        pressed ? "border border-transparent" : "text-muted-foreground",
      )}
    >
      {children}
    </Button>
  );
}

/**
 * Both | renthub | propertyhub | Favorites. "Favorites" is the list panel's Favorites tab (only
 * the favorites, on the map and in the list); picking a source leaves it for "On map".
 */
function SourceToggle({ applied, apply, className }: ControlProps) {
  const favoritesTab = useMapUi((s) => s.activeTab === "favorites");
  const setTab = useMapUi((s) => s.setTab);
  const value = favoritesTab ? FAVORITES : allSources(applied.sources) ? BOTH : applied.sources[0];
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      value={value}
      onValueChange={(next) => {
        if (next === FAVORITES) {
          setTab("favorites");
          return;
        }
        if (next === BOTH) apply({ ...applied, sources: LISTING_SOURCES });
        else if (isSource(next)) apply({ ...applied, sources: [next] });
        else return;
        if (favoritesTab) setTab("map");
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
      <ToggleGroupItem value={FAVORITES} className="px-2.5" aria-label="Favorites">
        <Heart className={cn(favoritesTab && "fill-rose-600 text-rose-600")} aria-hidden />
        <span className="max-2xl:hidden">Favorites</span>
      </ToggleGroupItem>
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
