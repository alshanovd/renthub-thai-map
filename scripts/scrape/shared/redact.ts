/**
 * Contact redaction for owners' free text (descriptions, names, captions). Shared by every source:
 * phones, e-mails and messenger ids are replaced with `REDACTED` before anything is stored.
 */

export const REDACTED = "[contact removed]";

const CONTACT_PATTERNS: Array<[RegExp, string]> = [
  // LINE / messenger links.
  [
    /https?:\/\/(?:line\.me|lin\.ee|page\.line\.me|wa\.me|api\.whatsapp\.com)\/[^\s"'<>]*/gi,
    REDACTED,
  ],
  // E-mail addresses (also inside `mailto:` hrefs).
  [/[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi, REDACTED],
  // Messenger ids after a label: "Line ID: @abc", "LINE: 0812345678", "WeChat: abc", "ไลน์ : abc".
  [
    /((?:\bline|\bwechat|\bwhatsapp|ไลน์|ไอดีไลน์)(?:\s*id)?\s*(?:[:：]|&nbsp;)+\s*)@?[\w.+-]+/gi,
    `$1${REDACTED}`,
  ],
  // ... or without a colon when the id is an @handle: "Line ID @abc".
  [/((?:\bline|ไลน์)(?:\s*id)?(?:\s|&nbsp;)*)@[\w.-]+/gi, `$1${REDACTED}`],
  // Bare LINE official-account handles containing a digit: "@698abcde".
  [/(?<!\.)@(?=[\w.-]*\d)[a-z0-9._-]{4,}/gi, REDACTED],
  // Thai numbers with a country code: "(+66) 53 123 456", "+66 81 234 5678".
  [/\(?\+?66\)?[\s.-]*\d(?:[\s.-]?\d){7,9}(?!\d)/g, REDACTED],
  // Phone numbers: 9-12 digits with optional separators, e.g. 081-234-5678, 053123456.
  [/(?<![\w/=%#&-])\+?\d(?:[\s.+-]?\d){8,11}(?![\w%])/g, REDACTED],
];

/** Removes owners' phone numbers, e-mails and messenger ids from free text. */
export function redactContacts(value: string): string;
export function redactContacts(value: string | null): string | null;
export function redactContacts(value: string | null): string | null {
  if (value === null) return null;
  let out = value;
  for (const [pattern, replacement] of CONTACT_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}
