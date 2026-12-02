/**
 * Owner contacts → `listings.contacts`. Shared by every source: accepts renthub's
 * `contactInformation` (an array of `{name, email, lineId, whatsApp, phone: [{phoneNumber,
 * extension, range, isMobilePhone}]}`) and propertyhub's contact object (`{name, phone: string[],
 * lineId, whatsapp, email, hideEmail, isAgency, companyName}`), or a single object / array of
 * either. Free-text contacts (descriptions, names, captions) are still redacted (`redact.ts`).
 */
import { z } from "zod";

import type { ListingContacts } from "@/lib/db/schema";

/** A string or number field; anything else (or a wrong type) becomes null instead of failing. */
const looseText = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((value) => (value === null || value === undefined ? null : String(value)))
  .catch(null);
const looseBool = z.boolean().nullish().catch(null);

/** renthub `phone[]` item; `range` and `isMobilePhone` are dropped. */
export const RawPhoneSchema = z.object({
  phoneNumber: looseText,
  extension: looseText,
});
export type RawPhone = z.infer<typeof RawPhoneSchema>;

/** One contact entry of either source. Every field is optional and never fails validation. */
export const RawContactSchema = z.object({
  name: looseText,
  phone: z
    .union([z.string(), z.array(z.union([z.string(), RawPhoneSchema]).nullable().catch(null))])
    .nullish()
    .catch(null),
  lineId: looseText,
  /** renthub spelling. */
  whatsApp: looseText,
  /** propertyhub spelling. */
  whatsapp: looseText,
  email: looseText,
  hideEmail: looseBool,
  isAgency: looseBool,
  companyName: looseText,
});
export type RawContact = z.infer<typeof RawContactSchema>;

/**
 * A source's contact field: one entry or a list of them. A shape we don't recognise becomes
 * null (no contacts) rather than making the whole listing invalid.
 */
export const RawContactsSchema = z
  .union([z.array(RawContactSchema.nullable().catch(null)), RawContactSchema])
  .nullish()
  .catch(null);
export type RawContacts = z.infer<typeof RawContactsSchema>;

type ContactInput = Partial<Omit<RawContact, "phone">> & {
  phone?: string | readonly (string | Partial<RawPhone> | null)[] | null;
};

const clean = (value: string | null | undefined): string | null => {
  const trimmed = value?.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed : null;
};

const digits = (value: string) => value.replace(/\D/g, "");

/** `"66"` / `"+66"` is only Thailand's country code, not a WhatsApp number. */
function cleanWhatsapp(value: string | null | undefined): string | null {
  const cleaned = clean(value);
  return cleaned && digits(cleaned) !== "66" ? cleaned : null;
}

/** `"0812345678"`, or `"0812345678 ext 12"` when renthub gives an extension. */
function formatPhone(phone: string | Partial<RawPhone> | null): string | null {
  if (typeof phone === "string") return clean(phone);
  const number = clean(phone?.phoneNumber);
  if (!number) return null;
  const extension = clean(phone?.extension);
  return extension ? `${number} ext ${extension}` : number;
}

function phonesOf(phone: ContactInput["phone"]): string[] {
  if (phone === null || phone === undefined) return [];
  const list = typeof phone === "string" ? [phone] : phone;
  return list.map(formatPhone).filter((value): value is string => value !== null);
}

/**
 * Raw contacts → `ListingContacts`: trimmed, empty strings dropped, phones de-duplicated (by
 * their digits), the email dropped when `hideEmail` is set. Several entries are merged: phones
 * from all of them, other fields from the first entry that has them. Returns `{}` for none.
 */
export function normalizeContacts(
  raw: ContactInput | readonly (ContactInput | null)[] | null | undefined,
): ListingContacts {
  const entries = (Array.isArray(raw) ? raw : [raw]).filter(
    (entry): entry is ContactInput => typeof entry === "object" && entry !== null,
  );
  const first = <T>(pick: (entry: ContactInput) => T | null | undefined): T | null => {
    for (const entry of entries) {
      const value = pick(entry);
      if (value !== null && value !== undefined) return value;
    }
    return null;
  };

  const phones: string[] = [];
  const seen = new Set<string>();
  for (const phone of entries.flatMap((entry) => phonesOf(entry.phone))) {
    const key = digits(phone) || phone;
    if (seen.has(key)) continue;
    seen.add(key);
    phones.push(phone);
  }

  const contacts: ListingContacts = {};
  const name = first((entry) => clean(entry.name));
  if (name) contacts.name = name;
  if (phones.length > 0) contacts.phones = phones;
  const lineId = first((entry) => clean(entry.lineId));
  if (lineId) contacts.lineId = lineId;
  const whatsapp = first((entry) => cleanWhatsapp(entry.whatsapp ?? entry.whatsApp));
  if (whatsapp) contacts.whatsapp = whatsapp;
  const email = first((entry) => (entry.hideEmail === true ? null : clean(entry.email)));
  if (email) contacts.email = email;
  const isAgency = first((entry) => entry.isAgency);
  if (typeof isAgency === "boolean") contacts.isAgency = isAgency;
  const companyName = first((entry) => clean(entry.companyName));
  if (companyName) contacts.companyName = companyName;
  return contacts;
}

/**
 * Counts only, never values: `contacts: 3/3 with phone · 2/3 LINE · 1/3 email · 0/3 WhatsApp`.
 */
export function contactsSummary(all: readonly (ListingContacts | null | undefined)[]): string {
  const total = all.length;
  const count = (has: (contacts: ListingContacts) => boolean) =>
    all.filter((contacts) => contacts && has(contacts)).length;
  return (
    `contacts: ${count((c) => (c.phones?.length ?? 0) > 0)}/${total} with phone · ` +
    `${count((c) => Boolean(c.lineId))}/${total} LINE · ` +
    `${count((c) => Boolean(c.email))}/${total} email · ` +
    `${count((c) => Boolean(c.whatsapp))}/${total} WhatsApp · ` +
    `${count((c) => Object.keys(c).length === 0)}/${total} none`
  );
}
