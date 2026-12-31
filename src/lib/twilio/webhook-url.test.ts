import { describe, expect, it } from "vitest";
import twilio from "twilio";
import { siteUrl } from "@/lib/site";
import { hookUrl, signedUrl, webhookBase } from "./webhook-url";

const preview = { VERCEL_ENV: "preview", VERCEL_BRANCH_URL: "app-git-staging-team.vercel.app", VERCEL_URL: "app-abc123-team.vercel.app" };

describe("webhookBase", () => {
  it("prefers the explicit address, then the preview's own, then the site", () => {
    expect(webhookBase({ ...preview, TWILIO_WEBHOOK_BASE_URL: "https://hooks.example.com/" })).toBe("https://hooks.example.com");
    expect(webhookBase(preview)).toBe("https://app-git-staging-team.vercel.app");
    expect(webhookBase({ VERCEL_ENV: "preview", VERCEL_URL: "app-abc123-team.vercel.app" })).toBe("https://app-abc123-team.vercel.app");
    expect(webhookBase({ VERCEL_ENV: "production", VERCEL_URL: "app-abc123-team.vercel.app" })).toBe(siteUrl());
    expect(webhookBase({})).toBe(siteUrl());
  });

  it("never sends a preview's calls to production", () => {
    expect(webhookBase({ ...preview, NEXT_PUBLIC_SITE_URL: "https://production.example.com" })).not.toContain("production");
  });
});

describe("signature address", () => {
  const callId = "11111111-1111-4111-8111-111111111111";
  const token = "test-token";
  const params = { CallSid: "CA1", CallStatus: "ringing" };

  it("carries only our call id", () => {
    expect(hookUrl("voice", callId, preview)).toBe(`https://app-git-staging-team.vercel.app/api/twilio/voice/${callId}`);
  });

  it("rebuilds the address Twilio signed, whatever host the request arrived on", () => {
    const signature = twilio.getExpectedTwilioSignature(token, hookUrl("lead-status", callId, preview), params);
    const inside = `http://127.0.0.1:3000/api/twilio/lead-status/${callId}`;
    const check = (t: string, url: string, p: Record<string, string>) => twilio.validateRequest(t, signature, url, p);
    expect(check(token, signedUrl(inside, preview), params)).toBe(true);
    expect(check("another-company", signedUrl(inside, preview), params)).toBe(false);
    expect(check(token, signedUrl(inside, preview), { ...params, CallStatus: "completed" })).toBe(false);
    expect(check(token, signedUrl(inside.replace("lead-status", "agent-status"), preview), params)).toBe(false);
  });

  const guarded = { ...preview, VERCEL_AUTOMATION_BYPASS_SECRET: "example/secret+1" };
  const suffix = "?x-vercel-protection-bypass=example%2Fsecret%2B1";

  it("carries the bypass on a preview that has one, and only there", () => {
    expect(hookUrl("voice", callId, guarded)).toBe(hookUrl("voice", callId, preview) + suffix);
    expect(hookUrl("voice", callId, preview)).not.toContain("?");
    for (const VERCEL_ENV of ["production", undefined]) {
      const env = { ...guarded, VERCEL_ENV };
      expect(hookUrl("voice", callId, env)).not.toContain("?");
      expect(signedUrl(`https://x.test/api/twilio/voice/${callId}${suffix}`, env)).not.toContain("?");
    }
  });

  it("still validates with the bypass kept, stripped or tampered with on the way in", () => {
    const signature = twilio.getExpectedTwilioSignature(token, hookUrl("voice", callId, guarded), params);
    const path = `http://127.0.0.1:3000/api/twilio/voice/${callId}`;
    for (const arrived of [path, path + suffix, `${path}?other=1`]) {
      expect(twilio.validateRequest(token, signature, signedUrl(arrived, guarded), params)).toBe(true);
    }
    expect(twilio.validateRequest(token, signature, signedUrl(path, preview), params)).toBe(false);
  });
});
