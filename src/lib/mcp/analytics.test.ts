import { describe, expect, it } from "vitest";
import { agentLines, bestHours, hourLines, maskPhone, searchTerm, sourceLines, topOutcomes, totals, type CallFact } from "./analytics";

const call = (p: Partial<CallFact>): CallFact => ({
  campaignId: "c1",
  agentId: "a1",
  startedAt: "2026-12-01T09:10:00Z",
  answeredAt: null,
  endedAt: null,
  outcomeGroup: "no_connect",
  outcomeLabel: "No answer",
  ...p,
});

describe("totals", () => {
  it("counts connects like the Performance page", () => {
    const t = totals([
      call({}),
      call({ outcomeGroup: "connect", outcomeLabel: "Not interested", answeredAt: "2026-12-01T09:10:00Z", endedAt: "2026-12-01T09:12:00Z" }),
      call({ outcomeGroup: "conversion", outcomeLabel: "Qualified", answeredAt: "2026-12-01T09:20:00Z", endedAt: "2026-12-01T09:24:00Z" }),
      call({ outcomeGroup: "dnc", outcomeLabel: "DNC" }),
      call({ outcomeGroup: null, outcomeLabel: null }),
    ]);
    expect(t).toMatchObject({ dials: 5, connects: 2, conversions: 1, dnc: 1, undisposed: 1, talkMinutes: 6 });
    expect(t.connectRate).toBe(0.4);
    expect(t.conversionRate).toBe(0.5);
  });

  it("has no rates for zero calls", () => {
    expect(totals([])).toMatchObject({ dials: 0, connectRate: null, conversionRate: null });
  });

  it("ignores negative or broken talk times", () => {
    expect(totals([call({ answeredAt: "2026-12-01T09:12:00Z", endedAt: "2026-12-01T09:10:00Z" })]).talkMinutes).toBe(0);
  });
});

describe("topOutcomes", () => {
  it("sorts by count and labels undisposed calls", () => {
    const r = topOutcomes([call({}), call({}), call({ outcomeLabel: null, outcomeGroup: null })]);
    expect(r).toEqual([
      { outcome: "No answer", calls: 2 },
      { outcome: "Not yet disposed", calls: 1 },
    ]);
  });
});

describe("agentLines", () => {
  it("counts active days in the chosen time zone", () => {
    // 23:30 UTC on 1 Dec is 04:30 on 2 Dec in Karachi.
    const lines = agentLines(
      [call({ startedAt: "2026-12-01T10:00:00Z" }), call({ startedAt: "2026-12-01T23:30:00Z" })],
      "Asia/Karachi",
    );
    expect(lines[0]).toMatchObject({ agentId: "a1", dials: 2, activeDays: 2, dialsPerActiveDay: 1 });
    expect(agentLines([call({ startedAt: "2026-12-01T10:00:00Z" }), call({ startedAt: "2026-12-01T23:30:00Z" })], "UTC")[0].activeDays).toBe(1);
  });
});

describe("hourLines / bestHours", () => {
  it("buckets by local hour and weekday", () => {
    const { hours, weekdays } = hourLines(
      [call({ startedAt: "2026-12-01T09:10:00Z", outcomeGroup: "connect" }), call({ startedAt: "2026-12-01T09:50:00Z" })],
      "Europe/London",
    );
    expect(hours[9]).toMatchObject({ dials: 2, connects: 1, connectRate: 0.5 });
    expect(weekdays.find((d) => d.day === "Tue")).toMatchObject({ dials: 2 });
  });

  it("only recommends hours with enough dials", () => {
    const calls = [
      ...Array.from({ length: 20 }, () => call({ startedAt: "2026-12-01T10:00:00Z", outcomeGroup: "connect" })),
      ...Array.from({ length: 5 }, () => call({ startedAt: "2026-12-01T11:00:00Z", outcomeGroup: "connect" })),
    ];
    const best = bestHours(hourLines(calls, "UTC").hours);
    expect(best.map((h) => h.hour)).toEqual([10]);
  });
});

describe("sourceLines", () => {
  it("rates per dialed lead", () => {
    const [s] = sourceLines([
      { sourceKey: "s1", status: "qualified", attempts: 2 },
      { sourceKey: "s1", status: "rejected", attempts: 1 },
      { sourceKey: "s1", status: "assigned", attempts: 0 },
      { sourceKey: "s1", status: "converted", attempts: 3 },
    ]);
    expect(s).toMatchObject({ leads: 4, dialed: 3, qualified: 1, converted: 1, rejected: 1 });
    expect(s.qualifiedRate).toBe(0.667);
    expect(s.rejectedRate).toBe(0.333);
  });
});

describe("maskPhone / searchTerm", () => {
  it("never shows more than the last four digits", () => {
    expect(maskPhone("+92 300 1234567")).toBe("•••4567");
    expect(maskPhone("12")).toBe("•••");
    expect(maskPhone(null)).toBeNull();
  });

  it("strips PostgREST filter syntax and escapes wildcards", () => {
    expect(searchTerm("acme),email.ilike.*")).toBe("acme email.ilike.");
    expect(searchTerm("50%_off")).toBe("50\\%\\_off");
    expect(searchTerm(" a ")).toBeNull();
  });
});
