import { afterEach, describe, expect, it, vi } from "vitest";
import { dialLeadTwiml, hangUpTwiml } from "./twiml";

const base = { callId: "11111111-1111-4111-8111-111111111111", to: "+12025550101", callerId: "+12025550102" };

afterEach(() => vi.unstubAllEnvs());

describe("dialLeadTwiml", () => {
  it.each([
    ["preview", "example-secret", 2],
    ["preview", "", 0],
    ["production", "example-secret", 0],
  ])("on %s with bypass \"%s\" adds it to %i callback addresses", (vercelEnv, secret, count) => {
    vi.stubEnv("VERCEL_ENV", vercelEnv);
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", secret);
    const xml = dialLeadTwiml({ ...base, record: true });
    expect(xml.split("?x-vercel-protection-bypass=example-secret\"").length - 1).toBe(count);
    expect(xml.includes("x-vercel-protection-bypass")).toBe(count > 0);
  });

  it("dials the lead and reports on the lead's leg", () => {
    const xml = dialLeadTwiml({ ...base, record: false });
    expect(xml).toContain(`callerId="${base.callerId}"`);
    expect(xml).toContain(`>${base.to}</Number>`);
    expect(xml).toContain('statusCallbackEvent="initiated ringing answered completed"');
    expect(xml).toMatch(new RegExp(`statusCallback="[^"?]+/api/twilio/lead-status/${base.callId}"`));
  });

  it("records only when asked to", () => {
    expect(dialLeadTwiml({ ...base, record: false })).not.toMatch(/record/i);
    const xml = dialLeadTwiml({ ...base, record: true });
    expect(xml).toContain('record="record-from-answer-dual"');
    expect(xml).toContain(`/api/twilio/recording/${base.callId}"`);
  });
});

it("hangs up, escaping any message", () => {
  expect(hangUpTwiml()).toContain("<Hangup/>");
  expect(hangUpTwiml("a < b")).toContain("a &lt; b");
});
