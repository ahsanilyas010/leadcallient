import { describe, expect, it } from "vitest";
import { resolveCallerId } from "./caller-id";

// 555-01xx numbers are reserved for examples.
const A = "+12025550101";
const B = "+12025550102";
const owned = [{ phone_number: A, capabilities: { voice: true } }, { phone_number: B, capabilities: {} }];

describe("resolveCallerId", () => {
  it("uses the campaign's number, then the company default", () => {
    expect(resolveCallerId({ campaignCallerId: B, defaultCallerId: A, owned })).toEqual({ ok: true, callerId: B });
    expect(resolveCallerId({ campaignCallerId: null, defaultCallerId: A, owned })).toEqual({ ok: true, callerId: A });
    expect(resolveCallerId({ campaignCallerId: "  ", defaultCallerId: A, owned })).toEqual({ ok: true, callerId: A });
  });

  it("refuses a number the company doesn't own, without falling back quietly", () => {
    const r = resolveCallerId({ campaignCallerId: "+12025550199", defaultCallerId: A, owned });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("not one of your Twilio numbers") });
    expect(resolveCallerId({ campaignCallerId: null, defaultCallerId: A, owned: [] }).ok).toBe(false);
  });

  it("refuses when nothing is set, or the number has no voice", () => {
    expect(resolveCallerId({ campaignCallerId: null, defaultCallerId: null, owned }).ok).toBe(false);
    expect(resolveCallerId({ campaignCallerId: A, defaultCallerId: null, owned: [{ phone_number: A, capabilities: { voice: false } }] }).ok).toBe(false);
  });
});
