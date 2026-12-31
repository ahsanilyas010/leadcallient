import { describe, expect, it } from "vitest";
import { applyAgentEvent, applyLeadEvent, type LegEvent, type TwilioCallRow } from "./call-events";

const T0 = new Date("2026-01-05T10:00:00.000Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const row = (o: Partial<TwilioCallRow> = {}): TwilioCallRow => ({
  status: "initiated",
  provider_call_sid: "CA_agent",
  lead_call_sid: null,
  answered_at: null,
  ended_at: null,
  duration_seconds: null,
  ...o,
});
const lead = (callStatus: string, durationSeconds?: number): LegEvent => ({ callSid: "CA_lead", callStatus, durationSeconds });
const agent = (callStatus: string): LegEvent => ({ callSid: "CA_agent", callStatus });

// Applies events in order, as the database would, skipping refused ones.
function play(steps: ["lead" | "agent", LegEvent, number][], start = row()): TwilioCallRow {
  return steps.reduce((r, [who, ev, s]) => {
    const t = who === "lead" ? applyLeadEvent(r, ev, at(s)) : applyAgentEvent(r, ev, at(s));
    return t.ok ? { ...r, ...t.patch } : r;
  }, start);
}

describe("lead leg", () => {
  it("follows an answered call from start to finish", () => {
    const end = play([
      ["agent", agent("answered"), 0],
      ["lead", lead("initiated"), 1],
      ["lead", lead("ringing"), 2],
      ["lead", lead("in-progress"), 8],
      ["lead", lead("completed", 42), 50],
      ["agent", agent("completed"), 51],
    ]);
    expect(end).toMatchObject({
      status: "completed",
      lead_call_sid: "CA_lead",
      answered_at: at(8).toISOString(),
      ended_at: at(50).toISOString(),
      duration_seconds: 42,
    });
  });

  it("does not count the agent's own pick-up as an answer", () => {
    expect(play([["agent", agent("answered"), 0]]).answered_at).toBeNull();
    expect(play([["lead", lead("ringing"), 0]]).answered_at).toBeNull();
  });

  it.each(["busy", "no-answer", "failed", "canceled"])("records %s without an answer time", (s) => {
    const end = play([["lead", lead("ringing"), 1], ["lead", lead(s), 20]]);
    expect(end).toMatchObject({ status: s, answered_at: null, duration_seconds: null });
  });

  it("never moves backwards when callbacks arrive late", () => {
    const end = play([
      ["lead", lead("completed", 30), 40],
      ["lead", lead("in-progress"), 41],
      ["lead", lead("ringing"), 42],
      ["lead", lead("initiated"), 43],
    ]);
    expect(end).toMatchObject({ status: "completed", ended_at: at(40).toISOString(), answered_at: at(10).toISOString(), duration_seconds: 30 });
    expect(play([["lead", lead("in-progress"), 5], ["lead", lead("ringing"), 6]])).toMatchObject({ status: "in-progress", answered_at: at(5).toISOString() });
  });

  it("ignores a repeated callback", () => {
    const once = play([["lead", lead("in-progress"), 5], ["lead", lead("completed", 9), 14]]);
    expect(play([["lead", lead("completed", 9), 99], ["lead", lead("busy"), 100]], once)).toEqual(once);
  });

  it("refuses events from a different call", () => {
    expect(applyLeadEvent(row({ lead_call_sid: "CA_other" }), lead("completed", 5), T0).ok).toBe(false);
  });
});

describe("agent leg", () => {
  it("closes the call only when the lead was never dialled", () => {
    expect(play([["agent", agent("no-answer"), 20]]).status).toBe("failed");
    expect(play([["agent", agent("canceled"), 2]]).status).toBe("canceled");
    expect(play([["agent", agent("completed"), 2]]).status).toBe("canceled");
  });

  it("leaves the result to the lead's leg once that exists", () => {
    const r = play([["lead", lead("in-progress"), 5], ["agent", agent("completed"), 30]]);
    expect(r).toMatchObject({ status: "in-progress", ended_at: null });
  });

  it("lets the lead's final result correct an early close", () => {
    const r = play([["agent", agent("completed"), 30], ["lead", lead("completed", 20), 31]]);
    expect(r).toMatchObject({ status: "completed", duration_seconds: 20, lead_call_sid: "CA_lead" });
  });

  it("saves its id once and refuses another call's events", () => {
    expect(play([["agent", agent("initiated"), 0]], row({ provider_call_sid: null })).provider_call_sid).toBe("CA_agent");
    expect(applyAgentEvent(row({ provider_call_sid: "CA_other" }), agent("completed"), T0).ok).toBe(false);
  });
});
