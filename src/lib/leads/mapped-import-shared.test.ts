import { describe, expect, it } from "vitest";
import { detectHeaderRow, validateMapping } from "./mapped-import-shared";

describe("detectHeaderRow", () => {
  it("keeps row 1 for a normal file", () => {
    expect(detectHeaderRow([["Name", "Phone", "Email"], ["A", "1", "a@x.com"]])).toBe(0);
  });
  it("skips title lines above the real headers", () => {
    const aoa = [
      ["Follow-up list: ranked by likelihood"],
      ["Scores are set in the blue cells"],
      [],
      ["#", "Company", "Contact", "Phone", "Email", "Score"],
      ["1", "Acme", "Mark", "0203 519 2182", "m@acme.co.uk", "62"],
    ];
    expect(detectHeaderRow(aoa)).toBe(3);
  });
  it("handles a one- or two-column file", () => {
    expect(detectHeaderRow([["Phone"], ["07700 900123"]])).toBe(0);
    expect(detectHeaderRow([[], ["Name", "Phone"], ["A", "1"]])).toBe(1);
  });
});

describe("validateMapping", () => {
  it("refuses a mapping that keeps only extra columns", () => {
    const check = validateMapping(["Column 2"], {
      name: { none: true },
      phone: { none: true },
      company: { none: true },
      email: { none: true },
      keepExtra: true,
      extra: { "Column 2": { label: "Column 2" } },
    } as never);
    expect(check.ok).toBe(false);
  });
});
