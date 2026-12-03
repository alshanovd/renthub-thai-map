"use client";

import { AdvancedMarker } from "@vis.gl/react-google-maps";
import { ChevronLeft, ChevronRight, Heart } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  ContactsBlock,
  groupMemberIds,
  ListingBadges,
  PriceLines,
} from "@/components/list/listing-details";
import { LazyImage } from "@/components/ui-ext/lazy-image";
import { Spinner } from "@/components/ui-ext/spinner";
import { useFavorites } from "@/lib/favorites";
import { thumbUrl, thumbUrlFor } from "@/lib/images";
import { formatPinPrice } from "@/lib/listings/format";
import type { ListingCard, Pin, PriceMode } from "@/lib/listings/types";
import { useCard } from "@/lib/queries";
import { type MapUiState, useMapUi } from "@/lib/store";
import { type StepDirection, usePhotoStepper } from "@/lib/use-photo-stepper";
import { cn } from "@/lib/utils";

const HIDE_DELAY_MS = 100;
const PREVIEW_Z = 2_000_000;

const pinHoverId = (state: MapUiState) => (state.hoverSource === "pin" ? state.hoveredId : null);

type PinPreviewProps = {
  /** Pins currently drawn, by id. */
  pinsById: ReadonlyMap<string, Pin>;
  mode: PriceMode;
};

/**
 * Thumbnail popover above a hovered pin. The card data is fetched on hover (`useCard`); until it
 * arrives the same frame shows a photo loader and the pin's price (no name). Hiding is delayed by 100 ms and cancelled while the
 * pointer is over the popover, so moving from the pin to the popover doesn't flicker.
 */
export function PinPreview({ pinsById, mode }: PinPreviewProps) {
  const [shownId, setShownId] = useState<string | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const overPopover = useRef(false);
  /** Set when a press starts on a carousel arrow, so the marker's click doesn't select. */
  const navPress = useRef(false);
  const select = useMapUi((s) => s.select);
  const selectedId = useMapUi((s) => s.selectedId);
  const { isFavorite, toggle } = useFavorites();

  const scheduleHide = useCallback(() => {
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!overPopover.current && pinHoverId(useMapUi.getState()) === null) setShownId(null);
    }, HIDE_DELAY_MS);
  }, []);

  useEffect(() => {
    const unsubscribe = useMapUi.subscribe((state, prev) => {
      const id = pinHoverId(state);
      if (id === pinHoverId(prev)) return;
      if (id === null) {
        scheduleHide();
      } else {
        clearTimeout(hideTimer.current);
        overPopover.current = false;
        setShownId(id);
      }
    });
    return () => {
      unsubscribe();
      clearTimeout(hideTimer.current);
    };
  }, [scheduleHide]);

  const onMouseEnter = useCallback(() => {
    overPopover.current = true;
    clearTimeout(hideTimer.current);
  }, []);
  const onMouseLeave = useCallback(() => {
    overPopover.current = false;
    scheduleHide();
  }, [scheduleHide]);
  const setNavPress = useCallback((pressed: boolean) => {
    navPress.current = pressed;
  }, []);
  const onClick = useCallback(() => {
    if (navPress.current) {
      navPress.current = false;
      return;
    }
    if (shownId !== null) select(shownId, "pin");
  }, [select, shownId]);

  const pin = shownId === null ? undefined : pinsById.get(shownId);
  const { data: listing } = useCard(pin ? pin.id : null);
  if (!pin) return null;

  return (
    <AdvancedMarker
      position={{ lat: pin.lat, lng: pin.lng }}
      zIndex={PREVIEW_Z}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onClick={onClick}
      anchorLeft="-50%"
      // Clears the pin with a ~4px gap; the selected pin is drawn larger.
      anchorTop={shownId === selectedId ? "calc(-100% - 38px)" : "calc(-100% - 32px)"}
    >
      <div className="w-[200px] overflow-hidden rounded-lg bg-white text-neutral-900 shadow-xl ring-1 ring-black/10">
        {listing ? (
          <>
            <div className="relative">
              <PreviewPhotos key={listing.id} listing={listing} onNavPress={setNavPress} />
              <FavoriteButton
                favorite={isFavorite(listing.id)}
                onNavPress={setNavPress}
                onToggle={() => toggle(listing.id, groupMemberIds(listing))}
              />
            </div>
            <div
              className="flex flex-col gap-0.5 p-2 text-xs"
              // A press on a contact link opens it; it must not also select the listing.
              onPointerDownCapture={(event) =>
                setNavPress(event.target instanceof Element && event.target.closest("a") !== null)
              }
            >
              <div className="line-clamp-2 text-sm leading-tight font-medium">{listing.name}</div>
              <ListingBadges listing={listing} className="my-0.5" />
              <PriceLines listing={listing} mode={mode} mutedClass="text-neutral-500" />
              <ContactsBlock listing={listing} className="mt-1" />
            </div>
          </>
        ) : (
          <div aria-busy="true">
            <div className="flex h-[150px] w-[200px] items-center justify-center bg-neutral-100">
              <Spinner className="size-5 text-neutral-500" label="Loading listing" />
            </div>
            <div className="p-2 text-sm font-semibold">
              {formatPinPrice(pin.price, pin.kind, mode)}
            </div>
          </div>
        )}
      </div>
    </AdvancedMarker>
  );
}

type FavoriteButtonProps = {
  favorite: boolean;
  onNavPress: (pressed: boolean) => void;
  onToggle: () => void;
};

/** Heart over the preview photo. Like the arrows, a press on it must not select the listing. */
function FavoriteButton({ favorite, onNavPress, onToggle }: FavoriteButtonProps) {
  return (
    <button
      type="button"
      aria-label={favorite ? "Remove from favorites" : "Add to favorites"}
      aria-pressed={favorite}
      className="absolute top-1.5 right-1.5 z-20 flex size-7 items-center justify-center rounded-full bg-white/90 shadow ring-1 ring-black/10 transition-transform hover:scale-110"
      onPointerDown={() => onNavPress(true)}
      onClick={onStep(onToggle)}
    >
      <Heart
        className={cn("size-4", favorite ? "fill-rose-600 text-rose-600" : "text-neutral-700")}
        aria-hidden
      />
    </button>
  );
}

/** Arrow click handler: steps without letting the click reach the card/marker. */
const onStep = (go: () => void) => (event: MouseEvent) => {
  event.stopPropagation();
  go();
};

const arrowClass =
  "absolute top-1/2 z-10 flex size-6 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-neutral-900 shadow ring-1 ring-black/10 hover:bg-white";

type PreviewPhotosProps = {
  listing: ListingCard;
  /** Called with `true` when a press starts on an arrow, `false` for any other press. */
  onNavPress: (pressed: boolean) => void;
};

/**
 * Small thumbnail carousel for the hover preview, with a single mounted photo (`LazyImage`);
 * arrow hover/focus/press silently preloads that side's neighbour (see `usePhotoStepper`).
 * Arrow presses are reported via `onNavPress`: the marker's `gmp-click` fires on the marker
 * element, outside React's propagation, so `stopPropagation` alone can't stop it.
 */
function PreviewPhotos({ listing, onNavPress }: PreviewPhotosProps) {
  const pictures = useMemo(
    () => (listing.pictures.length > 0 ? listing.pictures : listing.cover ? [listing.cover] : []),
    [listing.pictures, listing.cover],
  );
  const count = pictures.length;
  const { index, next, prev, preload } = usePhotoStepper(pictures, thumbUrlFor(listing.source));

  const pressArrow = (dir: StepDirection) => () => {
    onNavPress(true);
    preload(dir);
  };
  const preloadPrev = () => preload(-1);
  const preloadNext = () => preload(1);

  if (count === 0) {
    return (
      <div className="flex h-[150px] w-[200px] items-center justify-center bg-neutral-100 text-xs text-neutral-500">
        No photo
      </div>
    );
  }

  return (
    <div
      className="relative h-[150px] w-[200px] overflow-hidden bg-neutral-100"
      onPointerDownCapture={() => onNavPress(false)}
    >
      <LazyImage
        src={thumbUrl(pictures[index], listing.source)}
        alt=""
        width={200}
        height={150}
        className="absolute inset-0 size-full"
        placeholder={<div className="absolute inset-0 bg-neutral-100" />}
      />
      {count > 1 ? (
        <>
          <button
            type="button"
            className={cn(arrowClass, "left-1.5")}
            aria-label="Previous photo"
            onPointerEnter={preloadPrev}
            onFocus={preloadPrev}
            onPointerDown={pressArrow(-1)}
            onClick={onStep(prev)}
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            className={cn(arrowClass, "right-1.5")}
            aria-label="Next photo"
            onPointerEnter={preloadNext}
            onFocus={preloadNext}
            onPointerDown={pressArrow(1)}
            onClick={onStep(next)}
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>
          <span className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white tabular-nums">
            {index + 1}/{count}
          </span>
        </>
      ) : null}
    </div>
  );
}
