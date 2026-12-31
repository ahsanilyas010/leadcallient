import { describe, expect, it } from "vitest";
import { phoneChoiceAvailable, phoneProviderOf } from "./provider";

describe("phoneProviderOf", () => {
  it("is Zoom when the column doesn't exist yet (before migration 130)", () => {
    expect(phoneProviderOf({})).toBe("zoom");
    expect(phoneProviderOf(null)).toBe("zoom");
    expect(phoneChoiceAvailable({})).toBe(false);
  });

  it("reads the choice, and treats anything unknown as Zoom", () => {
    expect(phoneProviderOf({ phone_provider: "twilio" })).toBe("twilio");
    expect(phoneProviderOf({ phone_provider: "zoom" })).toBe("zoom");
    expect(phoneProviderOf({ phone_provider: "telnyx" })).toBe("zoom");
    expect(phoneChoiceAvailable({ phone_provider: "zoom" })).toBe(true);
  });
});
