import { describe, expect, it } from "vitest";

import { contactLinks, contactsEntries, lineHref, telHref, whatsappHref } from "./contacts";

// Fake values only (never real contacts in tests).

describe("contact links", () => {
  it("builds tel: links, keeping an extension", () => {
    expect(telHref("080-000-0000")).toBe("tel:0800000000");
    expect(telHref("+66 80 000 0000")).toBe("tel:+66800000000");
    expect(telHref("0800000000 ext 12")).toBe("tel:0800000000;ext=12");
    expect(telHref("no digits")).toBeNull();
  });

  it("opens LINE ids (official accounts start with @)", () => {
    expect(lineHref("fakeline")).toBe("https://line.me/ti/p/~fakeline");
    expect(lineHref("@fakeshop")).toBe("https://line.me/R/ti/p/@fakeshop");
    expect(lineHref(" fake line ")).toBe("https://line.me/ti/p/~fake%20line");
  });

  it("builds wa.me links with the Thai country code for local numbers", () => {
    expect(whatsappHref("080-000-0000")).toBe("https://wa.me/66800000000");
    expect(whatsappHref("+66 80 000 0000")).toBe("https://wa.me/66800000000");
    expect(whatsappHref("+1 555 000 0000")).toBe("https://wa.me/15550000000");
    expect(whatsappHref("66")).toBeNull();
  });

  it("lists phones, LINE, WhatsApp and e-mail, leaving empty fields out", () => {
    expect(
      contactLinks({
        name: "Owner",
        phones: ["0800000000", " ", "0800000001 ext 5"],
        lineId: "fakeline",
        whatsapp: "",
        email: "owner@example.com",
      }),
    ).toEqual([
      { kind: "phone", label: "0800000000", href: "tel:0800000000" },
      { kind: "phone", label: "0800000001 ext 5", href: "tel:0800000001;ext=5" },
      { kind: "line", label: "fakeline", href: "https://line.me/ti/p/~fakeline" },
      { kind: "email", label: "owner@example.com", href: "mailto:owner@example.com" },
    ]);
    expect(contactLinks({})).toEqual([]);
  });
});

describe("contactsEntries", () => {
  const owner = { name: "Owner", phones: ["0800000000"] };

  it("is empty when nobody has contacts", () => {
    expect(contactsEntries([{ source: "renthub", contacts: {} }])).toEqual([]);
  });

  it("shows the company next to the name and marks agents", () => {
    const [entry] = contactsEntries([
      {
        source: "propertyhub",
        contacts: {
          name: "Agent",
          companyName: "Fake Realty",
          isAgency: true,
          email: "a@example.com",
        },
      },
    ]);
    expect(entry).toMatchObject({
      source: "propertyhub",
      name: "Agent · Fake Realty",
      isAgency: true,
    });
  });

  it("shows each group member's contacts once when they differ, once in total when equal", () => {
    expect(
      contactsEntries([
        { source: "renthub", contacts: owner },
        { source: "propertyhub", contacts: { ...owner } },
      ]),
    ).toHaveLength(1);
    const differing = contactsEntries([
      { source: "renthub", contacts: owner },
      { source: "propertyhub", contacts: { name: "Agent", lineId: "@fakeshop" } },
      { source: "propertyhub", contacts: {} },
    ]);
    expect(differing.map((entry) => [entry.source, entry.name])).toEqual([
      ["renthub", "Owner"],
      ["propertyhub", "Agent"],
    ]);
  });
});
