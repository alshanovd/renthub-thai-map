import { describe, expect, it } from "vitest";

import { REDACTED, redactContacts } from "./redact";

describe("redactContacts", () => {
  it.each([
    ["Tel. 081-234-5678 (Khun A)", `Tel. ${REDACTED} (Khun A)`],
    ["call 0812345678", `call ${REDACTED}`],
    ["Fax: (+66) 53 123 456", `Fax: ${REDACTED}`],
    ["+66 81 234 5678", REDACTED],
    ["Phone: 02-026-6941", `Phone: ${REDACTED}`],
    ["E-mail: owner.name@gmail.com", `E-mail: ${REDACTED}`],
    ['<a href="mailto:a@b.co">a@b.co</a>', `<a href="mailto:${REDACTED}">${REDACTED}</a>`],
    ["Line ID: @myhotel", `Line ID: ${REDACTED}`],
    ["LINE : some.owner", `LINE : ${REDACTED}`],
    ["Line ID  @ecoroom", `Line ID  ${REDACTED}`],
    ["WeChat : pingping88", `WeChat : ${REDACTED}`],
    ["add @698iudrh", `add ${REDACTED}`],
    ["https://line.me/R/ti/p/@abc", REDACTED],
  ])("redacts %s", (input, expected) => {
    expect(redactContacts(input)).toBe(expected);
  });

  it.each([
    "Price 3,500 - 12,000 baht",
    "Open 09.00-18.00",
    "Online booking, 5 minutes to Maya mall",
    "Stay at Yantarasri @Nimman",
    "Built in 2019, 32 sqm, floor 5",
  ])("keeps %s", (input) => {
    expect(redactContacts(input)).toBe(input);
  });
});
