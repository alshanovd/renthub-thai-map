/**
 * Contact links for the card / preview / viewer Contacts block. Pure and client-safe.
 */
import type { ListingContacts, ListingSource } from "./types";

export type ContactLink = {
  kind: "phone" | "line" | "whatsapp" | "email";
  /** What the block shows (the value as the owner wrote it, or `LINE …`). */
  label: string;
  href: string;
};

/** A source's contacts, as shown in the block. */
export type ContactsEntry = {
  source: ListingSource;
  /** Owner or agent name, with the company when there is one. */
  name: string | null;
  isAgency: boolean;
  links: ContactLink[];
};

const text = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

/** `tel:` link: digits (and a leading `+`); an `ext 12` suffix becomes `;ext=12` (RFC 3966). */
export function telHref(phone: string): string | null {
  const [main, ext] = phone.split(/\s*ext\.?\s*/i);
  const plus = main.trim().startsWith("+") ? "+" : "";
  const digits = main.replace(/\D/g, "");
  if (digits.length === 0) return null;
  const extDigits = ext?.replace(/\D/g, "") ?? "";
  return `tel:${plus}${digits}${extDigits ? `;ext=${extDigits}` : ""}`;
}

/**
 * LINE: an official account id (`@shop`) opens `https://line.me/R/ti/p/@shop`, a personal id
 * opens `https://line.me/ti/p/~<id>`.
 */
export function lineHref(lineId: string): string {
  const id = lineId.trim();
  if (id.startsWith("@")) return `https://line.me/R/ti/p/@${encodeURIComponent(id.slice(1))}`;
  return `https://line.me/ti/p/~${encodeURIComponent(id)}`;
}

/** `https://wa.me/<digits>`; a Thai local number (`0…`) gets the `66` country code. */
export function whatsappHref(value: string): string | null {
  let digits = value.replace(/\D/g, "");
  if (/^0\d{8,9}$/.test(digits)) digits = `66${digits.slice(1)}`;
  return digits.length >= 6 ? `https://wa.me/${digits}` : null;
}

export const mailtoHref = (email: string): string => `mailto:${email.trim()}`;

/** The links of one listing's contacts, empty fields left out. */
export function contactLinks(contacts: ListingContacts): ContactLink[] {
  const links: ContactLink[] = [];
  for (const phone of contacts.phones ?? []) {
    const label = text(phone);
    const href = label ? telHref(label) : null;
    if (label && href) links.push({ kind: "phone", label, href });
  }
  const line = text(contacts.lineId);
  if (line) links.push({ kind: "line", label: line, href: lineHref(line) });
  const whatsapp = text(contacts.whatsapp);
  const waHref = whatsapp ? whatsappHref(whatsapp) : null;
  if (whatsapp && waHref) links.push({ kind: "whatsapp", label: whatsapp, href: waHref });
  const email = text(contacts.email);
  if (email) links.push({ kind: "email", label: email, href: mailtoHref(email) });
  return links;
}

function entryOf(source: ListingSource, contacts: ListingContacts): ContactsEntry | null {
  const name = text(contacts.name);
  const company = text(contacts.companyName);
  const links = contactLinks(contacts);
  const fullName = name && company && name !== company ? `${name} · ${company}` : (name ?? company);
  if (!fullName && links.length === 0) return null;
  return { source, name: fullName, isAgency: contacts.isAgency === true, links };
}

const entryKey = (entry: ContactsEntry) =>
  JSON.stringify([entry.name, entry.isAgency, entry.links.map((link) => link.href)]);

/**
 * The Contacts block's entries for a listing and the other members of its group: one per
 * member with contacts, members whose contacts are identical to an earlier one left out. Empty
 * when nobody has contacts.
 */
export function contactsEntries(
  members: readonly { source: ListingSource; contacts: ListingContacts }[],
): ContactsEntry[] {
  const seen = new Set<string>();
  const entries: ContactsEntry[] = [];
  for (const member of members) {
    const entry = entryOf(member.source, member.contacts);
    if (!entry) continue;
    const key = entryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  return entries;
}
