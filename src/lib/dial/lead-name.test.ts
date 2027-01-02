import { describe, expect, it } from "vitest";
import { dialLeadName } from "./lead-name";

const EMPTY = { company_name: null, full_name: null, first_name: null, last_name: null, contact_name: null };

describe("dialLeadName", () => {
  it("shows the company first, with the person under it", () => {
    expect(dialLeadName({ ...EMPTY, company_name: " Acme Ltd ", full_name: "Alice Adams" })).toEqual({
      title: "Acme Ltd",
      subline: "Alice Adams",
      meetingName: "Alice Adams",
    });
  });

  it("shows a company with no person on its own", () => {
    expect(dialLeadName({ ...EMPTY, company_name: "Acme Ltd", full_name: "  " })).toEqual({
      title: "Acme Ltd",
      subline: null,
      meetingName: "Acme Ltd",
    });
  });

  it("does not repeat the company when the person field holds the same text", () => {
    expect(dialLeadName({ ...EMPTY, company_name: "Acme Ltd", full_name: "Acme Ltd" }).subline).toBeNull();
  });

  it("says when only the person is known", () => {
    expect(dialLeadName({ ...EMPTY, first_name: "Alice", last_name: "Adams" })).toEqual({
      title: "Alice Adams",
      subline: "No company saved",
      meetingName: "Alice Adams",
    });
    expect(dialLeadName({ ...EMPTY, contact_name: "Bob" }).title).toBe("Bob");
  });

  it("says when neither is saved, treating blanks as missing", () => {
    expect(dialLeadName({ ...EMPTY, company_name: " ", full_name: "" })).toEqual({
      title: "No company or name saved",
      subline: null,
      meetingName: null,
    });
  });
});
