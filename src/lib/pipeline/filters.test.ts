import { describe, expect, it } from "vitest";
import { STAGES, STARTER_VIEWS, chipsFor, isEmpty, parseFilters, removeChip, serializeFilters, toRpcFilters } from "./filters";

describe("parseFilters / serializeFilters", () => {
  it("round-trips every kind of filter through a URL", () => {
    const f = {
      stage: ["callback", "appointment_overdue"],
      disposition: ["no_answer", "voicemail"],
      agent: ["unassigned", "11111111-1111-4111-8111-111111111111"],
      quiet_days: 7,
      next_action: "overdue" as const,
      appointment: "to_confirm" as const,
      attempts_min: 4,
      at_limit: true,
      has_email: true,
      has_phone: false,
      compliance: ["suppressed" as const],
      last_contact_from: "2026-11-01",
      q: "acme ltd",
    };
    const url = serializeFilters(f).toString();
    expect(parseFilters(new URLSearchParams(url))).toEqual(f);
  });

  it("drops malformed values instead of passing them on", () => {
    const f = parseFilters({
      stage: "new,drop table,reengage",
      campaign: "not-a-uuid,none",
      quiet_days: "7; select",
      next_action: "someday",
      last_contact_from: "yesterday",
      disposition: "Bad Code!,voicemail",
    });
    expect(f).toEqual({ stage: ["new", "reengage"], campaign: ["none"], disposition: ["voicemail"] });
  });

  it("ignores an empty search and never sets at_limit=false", () => {
    expect(parseFilters({ q: "   ", at_limit: "0" })).toEqual({});
  });

  it("serialises an empty filter to an empty query", () => {
    expect(serializeFilters({}).toString()).toBe("");
    expect(isEmpty({})).toBe(true);
  });
});

describe("chips", () => {
  it("gives one removable chip per active filter, and removing it clears just that filter", () => {
    const f = parseFilters({ stage: "callback", next_action: "today", last_contact_from: "2026-11-01", last_contact_to: "2026-11-30" });
    const chips = chipsFor(f);
    expect(chips.map((c) => c.key)).toEqual(["stage", "last_contact", "next_action"]);
    const without = removeChip(f, "last_contact");
    expect(without).toEqual({ stage: ["callback"], next_action: "today" });
  });
});

describe("stages and starter views", () => {
  it("has exactly the ten stages from the spec, two of them calculated", () => {
    expect(STAGES.map((s) => s.id)).toEqual([
      "new", "contacted", "callback", "interested", "appointment_set", "appointment_overdue", "close", "reengage", "won", "lost",
    ]);
    expect(STAGES.filter((s) => s.computed).map((s) => s.id)).toEqual(["appointment_overdue", "reengage"]);
  });

  it("ships the five call-sheet views, all valid filters", () => {
    expect(STARTER_VIEWS.map((v) => v.id)).toEqual(["overdue-appointments", "appointments-to-confirm", "close", "reengage", "callbacks-today"]);
    for (const v of STARTER_VIEWS) {
      expect(parseFilters(serializeFilters(v.filters))).toEqual(v.filters);
      expect(toRpcFilters(v.filters)).toEqual(v.filters);
    }
  });
});
