import { describe, expect, it } from "vitest";
import { healthOf, pickCallerId, type HealthCounts } from "./connections";
import { formatForDisplay, originalPhone, toE164 } from "../phone-format";

const line = { enabled: true, caller_ids: ["+442071838750", "+442071838751"], default_caller_id: "+442071838751" };
const h = (o: Partial<HealthCounts>): HealthCounts => ({ agents_total: 3, agents_ready: 0, agents_sign_in: 0, agents_unavailable: 0, ...o });

describe("healthOf", () => {
  it("is connected when at least one dial pad is ready", () => {
    expect(healthOf(line, h({ agents_ready: 1, agents_sign_in: 2 }))).toBe("connected");
  });
  it("reports sign-in expired when nobody is ready but someone needs to sign in", () => {
    expect(healthOf(line, h({ agents_sign_in: 1, agents_unavailable: 1 }))).toBe("sign-in-expired");
  });
  it("reports Smart Embed missing when dial pads never loaded", () => {
    expect(healthOf(line, h({ agents_unavailable: 2 }))).toBe("smart-embed-missing");
  });
  it("waits when nobody has reported recently", () => {
    expect(healthOf(line, h({}))).toBe("waiting");
  });
  it("has no agents when the role has nobody on it, or no report row exists", () => {
    expect(healthOf(line, h({ agents_total: 0 }))).toBe("no-agents");
    expect(healthOf(line, undefined)).toBe("no-agents");
  });
  it("flags a line with no caller IDs and a turned-off line before anything else", () => {
    expect(healthOf({ ...line, caller_ids: [] }, h({ agents_ready: 1 }))).toBe("no-caller-ids");
    expect(healthOf({ ...line, enabled: false }, h({ agents_ready: 1 }))).toBe("disabled");
  });
});

describe("pickCallerId", () => {
  it("lets a campaign override the line default when the number belongs to the line", () => {
    expect(pickCallerId("+442071838750", line)).toBe("+442071838750");
  });
  it("ignores a campaign number that is not on the line", () => {
    expect(pickCallerId("+14155550100", line)).toBe("+442071838751");
  });
  it("falls back to the default, then the first number, then null", () => {
    expect(pickCallerId(null, line)).toBe("+442071838751");
    expect(pickCallerId(undefined, { caller_ids: ["+442071838750"], default_caller_id: null })).toBe("+442071838750");
    expect(pickCallerId(null, { caller_ids: [], default_caller_id: null })).toBeNull();
  });
});

describe("phone helpers", () => {
  it("normalises to E.164 and never mutates the original text", () => {
    const raw = "  020 7183 8750 ";
    const r = toE164(raw, "GB");
    expect(r).toEqual({ ok: true, e164: "+442071838750" });
    expect(originalPhone(raw)).toBe("020 7183 8750");
  });
  it("rejects numbers that are too short or empty with a reason", () => {
    expect(toE164("123", "GB")).toMatchObject({ ok: false });
    expect(toE164("   ", "GB")).toMatchObject({ ok: false });
    expect(originalPhone("   ")).toBeNull();
  });
  it("shows a readable international format, and falls back to the input", () => {
    expect(formatForDisplay("+442071838750")).toBe("+44 20 7183 8750");
    expect(formatForDisplay("not a number")).toBe("not a number");
    expect(formatForDisplay(null)).toBe("");
  });
});
