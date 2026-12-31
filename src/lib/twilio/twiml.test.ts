import { describe, expect, it } from "vitest";
import { dialLeadTwiml, hangUpTwiml } from "./twiml";

const base = { callId: "11111111-1111-4111-8111-111111111111", to: "+12025550101", callerId: "+12025550102" };

describe("dialLeadTwiml", () => {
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
