/** Fake contact values only: never commit real owners' contacts. */
import { describe, expect, it } from "vitest";

import { contactsSummary, normalizeContacts, RawContactsSchema } from "./contacts";

describe("normalizeContacts (renthub shape)", () => {
  it("trims, drops empties, keeps extensions and de-duplicates phones", () => {
    expect(
      normalizeContacts([
        {
          name: " Fake  Owner ",
          email: "",
          lineId: "  ",
          whatsApp: null,
          phone: [
            { phoneNumber: " 0800000000 ", extension: null },
            { phoneNumber: "080 000 0000", extension: "" },
            { phoneNumber: "020000000", extension: " 12 " },
            { phoneNumber: "", extension: "5" },
            null,
          ],
        },
      ]),
    ).toEqual({ name: "Fake Owner", phones: ["0800000000", "020000000 ext 12"] });
  });

  it("merges several entries: phones from all, other fields from the first that has them", () => {
    expect(
      normalizeContacts([
        { name: null, phone: [{ phoneNumber: "0800000001" }], lineId: "fakeline" },
        { name: "Second", phone: [{ phoneNumber: "0800000002" }], lineId: "otherline" },
      ]),
    ).toEqual({ name: "Second", phones: ["0800000001", "0800000002"], lineId: "fakeline" });
  });

  it("returns {} for nothing usable", () => {
    expect(normalizeContacts(null)).toEqual({});
    expect(normalizeContacts(undefined)).toEqual({});
    expect(normalizeContacts([])).toEqual({});
    expect(normalizeContacts([{ name: " ", phone: [], email: null }])).toEqual({});
  });
});

describe("normalizeContacts (propertyhub shape)", () => {
  const base = {
    name: "Fake Agent",
    phone: ["0800000000", "0800000000", " 0811111111 "],
    lineId: "fakeline",
    whatsapp: "66",
    email: "owner@example.com",
    hideEmail: false,
    isAgency: true,
    companyName: " Example Co ",
  };

  it("maps every field and treats WhatsApp 66 as empty", () => {
    expect(normalizeContacts(base)).toEqual({
      name: "Fake Agent",
      phones: ["0800000000", "0811111111"],
      lineId: "fakeline",
      email: "owner@example.com",
      isAgency: true,
      companyName: "Example Co",
    });
    expect(normalizeContacts({ ...base, whatsapp: "+66" }).whatsapp).toBeUndefined();
    expect(normalizeContacts({ ...base, whatsapp: "66800000000" }).whatsapp).toBe("66800000000");
  });

  it("drops the email when hideEmail is set and keeps isAgency false", () => {
    const contacts = normalizeContacts({ ...base, hideEmail: true, isAgency: false });
    expect(contacts.email).toBeUndefined();
    expect(contacts.isAgency).toBe(false);
  });
});

describe("RawContactsSchema", () => {
  it("accepts both shapes and never fails on odd values", () => {
    expect(RawContactsSchema.parse({ phone: "0800000000", whatsapp: 66 })).toMatchObject({
      phone: "0800000000",
      whatsapp: "66",
    });
    expect(
      RawContactsSchema.parse([{ phone: [{ phoneNumber: 800000000, extension: 12 }], email: 5 }]),
    ).toEqual([
      expect.objectContaining({
        phone: [{ phoneNumber: "800000000", extension: "12" }],
        email: "5",
      }),
    ]);
    expect(RawContactsSchema.parse({ name: {}, phone: { x: 1 }, isAgency: "yes" })).toMatchObject({
      name: null,
      phone: null,
      isAgency: null,
    });
    expect(RawContactsSchema.parse("nonsense")).toBeNull();
    expect(RawContactsSchema.parse([1, { lineId: "fakeline" }])).toEqual([
      null,
      expect.objectContaining({ lineId: "fakeline" }),
    ]);
  });
});

describe("contactsSummary", () => {
  it("prints counts only", () => {
    const summary = contactsSummary([
      { phones: ["0800000000"], lineId: "fakeline" },
      { email: "owner@example.com" },
      {},
    ]);
    expect(summary).toBe(
      "contacts: 1/3 with phone · 1/3 LINE · 1/3 email · 0/3 WhatsApp · 1/3 none",
    );
    expect(summary).not.toContain("0800000000");
  });
});
