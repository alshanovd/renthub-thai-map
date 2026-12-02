"use client";

import { Mail, MessageCircle, Phone, Smartphone } from "lucide-react";
import type { MouseEvent } from "react";

import { listingUrl } from "@/lib/images";
import { type ContactLink, contactsEntries } from "@/lib/listings/contacts";
import { propertyTypeLabel, SOURCE_LABELS } from "@/lib/listings/facets";
import { displayPrices, formatPriceFull, formatShortTerms } from "@/lib/listings/format";
import type { ListingCard, ListingSource, PriceMode } from "@/lib/listings/types";
import { cn } from "@/lib/utils";

/**
 * Pieces shared by the list card, the pin preview and the viewer: badges, price lines, source
 * links and the Contacts block.
 */

const stop = (event: MouseEvent) => event.stopPropagation();

/** The listing and the other members of its duplicate group, the listing first. */
export function groupMembers(listing: ListingCard) {
  return [
    { id: listing.id, source: listing.source, slug: listing.slug, contacts: listing.contacts },
    ...listing.alternates,
  ];
}

/** Every id of the listing's group (for favorites: a heart on any member counts). */
export const groupMemberIds = (listing: ListingCard): string[] =>
  groupMembers(listing).map((member) => member.id);

const SOURCE_BADGE: Record<ListingSource, string> = {
  renthub: "bg-rose-50 text-rose-700 ring-rose-200",
  propertyhub: "bg-sky-50 text-sky-700 ring-sky-200",
};

const badgeBase =
  "inline-flex h-4 shrink-0 items-center rounded-full px-1.5 text-[10px] leading-none font-medium whitespace-nowrap ring-1 ring-inset";

export function SourceBadge({ source }: { source: ListingSource }) {
  return <span className={cn(badgeBase, SOURCE_BADGE[source])}>{SOURCE_LABELS[source]}</span>;
}

/** Type badge (`Condo`, `House`…) and one source badge per site the rental is listed on. */
export function ListingBadges({
  listing,
  className,
}: {
  listing: ListingCard;
  className?: string;
}) {
  const type = propertyTypeLabel(listing.propertyType);
  const sources = [...new Set(groupMembers(listing).map((member) => member.source))];
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1", className)}>
      {type ? (
        <span className={cn(badgeBase, "bg-neutral-100 text-neutral-700 ring-neutral-200")}>
          {type}
        </span>
      ) : null}
      {sources.map((source) => (
        <SourceBadge key={source} source={source} />
      ))}
    </div>
  );
}

/**
 * Daily and monthly lines, a short-contract line when one is offered, and (in short mode) the
 * per-term line `1 mo ฿4,500 · 3 mo ฿4,000`. The active mode's line is bold. A grouped listing
 * shows its group's combined prices (`displayPrices`).
 */
export function PriceLines({
  listing,
  mode,
  mutedClass = "text-muted-foreground",
}: {
  listing: ListingCard;
  mode: PriceMode;
  mutedClass?: string;
}) {
  const tone = (active: boolean) => (active ? "font-semibold" : mutedClass);
  const prices = displayPrices(listing);
  const terms = mode === "short" ? formatShortTerms(prices.shortTerms) : "";
  return (
    <>
      <p className={tone(mode === "day")}>{formatPriceFull(prices.daily, "day")}</p>
      <p className={tone(mode === "month")}>{formatPriceFull(prices.monthly, "month")}</p>
      {prices.short.type !== "NONE" ? (
        <p className={tone(mode === "short")}>
          <span className="font-normal">Short </span>
          {formatPriceFull(prices.short, "short")}
        </p>
      ) : null}
      {terms ? <p className={cn("tabular-nums", mutedClass)}>{terms}</p> : null}
    </>
  );
}

/** One "Open on renthub ↗" / "Open on propertyhub ↗" link per group member. */
export function SourceLinks({ listing, className }: { listing: ListingCard; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-0.5", className)}>
      {groupMembers(listing).map((member) => (
        <a
          key={member.id}
          href={listingUrl(member)}
          target="_blank"
          rel="noopener noreferrer"
          className="w-fit font-medium text-rose-700 hover:underline"
          onClick={stop}
        >
          Open on {SOURCE_LABELS[member.source]} ↗
        </a>
      ))}
    </div>
  );
}

const ICONS = {
  phone: Phone,
  line: MessageCircle,
  whatsapp: Smartphone,
  email: Mail,
} as const satisfies Record<ContactLink["kind"], unknown>;

const PREFIX: Record<ContactLink["kind"], string> = {
  phone: "",
  line: "LINE ",
  whatsapp: "WhatsApp ",
  email: "",
};

/**
 * Owner contacts of the listing and, when they differ, of its group's other members (labelled
 * by source). Phones are `tel:` links, LINE opens line.me, WhatsApp wa.me, e-mail `mailto:`.
 * Renders nothing when there are no contacts.
 */
export function ContactsBlock({
  listing,
  dark = false,
  className,
}: {
  listing: ListingCard;
  /** Light text for the viewer's dark header. */
  dark?: boolean;
  className?: string;
}) {
  const entries = contactsEntries(groupMembers(listing));
  if (entries.length === 0) return null;
  const labelled = entries.length > 1;
  return (
    <section
      aria-label="Contacts"
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-md p-1.5 text-[11px] leading-tight",
        dark ? "bg-white/10 text-white" : "bg-muted/70 text-foreground",
        className,
      )}
    >
      {entries.map((entry, index) => (
        <div key={`${entry.source}-${String(index)}`} className="flex min-w-0 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1">
            {labelled ? <SourceBadge source={entry.source} /> : null}
            <span className="truncate font-medium">{entry.name ?? "Contacts"}</span>
            {entry.isAgency ? (
              <span className={cn("shrink-0", dark ? "text-white/70" : "text-muted-foreground")}>
                · Agent
              </span>
            ) : null}
          </div>
          {entry.links.length > 0 ? (
            <ul className="flex min-w-0 flex-wrap gap-x-2 gap-y-0.5">
              {entry.links.map((link) => {
                const Icon = ICONS[link.kind];
                const external = link.kind === "line" || link.kind === "whatsapp";
                return (
                  <li key={`${link.kind}:${link.href}`} className="min-w-0">
                    <a
                      href={link.href}
                      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                      className={cn(
                        "flex min-w-0 items-center gap-1 hover:underline",
                        dark ? "text-white" : "text-sky-800",
                      )}
                      onClick={stop}
                    >
                      <Icon className="size-3 shrink-0" aria-hidden />
                      <span className="truncate">
                        {PREFIX[link.kind]}
                        {link.label}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ))}
    </section>
  );
}
