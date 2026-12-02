import { describe, expect, it } from "vitest";

import { fullUrl, listingUrl, thumbUrl, thumbUrlFor } from "./images";

describe("image helpers", () => {
  const path = "/listing_picture/202210/20221016/x9YoktzMV1tvpqcZCVNR.jpg";

  it("builds thumbnail and full CDN URLs per source", () => {
    expect(thumbUrl(path, "renthub")).toBe(`https://bcdn.renthub.in.th${path}?class=thumbnail`);
    expect(fullUrl(path, "renthub")).toBe(`https://bcdn.renthub.in.th${path}`);
    expect(thumbUrl("/pictures/a.jpg", "propertyhub")).toBe(
      "https://bcdn.propertyhub.in.th/pictures/a.jpg?class=thumbnail",
    );
    expect(fullUrl("/pictures/a.jpg", "propertyhub")).toBe(
      "https://bcdn.propertyhub.in.th/pictures/a.jpg",
    );
  });

  it("returns a stable thumbnail builder per source", () => {
    expect(thumbUrlFor("renthub")).toBe(thumbUrlFor("renthub"));
    expect(thumbUrlFor("propertyhub")(path)).toBe(thumbUrl(path, "propertyhub"));
  });

  it("builds the public listing URL per source", () => {
    expect(listingUrl({ source: "renthub", slug: "natee-place--3", id: "123" })).toBe(
      "https://www.renthub.in.th/en/natee-place--3",
    );
    expect(
      listingUrl({ source: "propertyhub", slug: "nice-house--aab10930", id: "ph-6480699" }),
    ).toBe("https://propertyhub.in.th/en/listings/nice-house--aab10930---6480699");
  });
});
