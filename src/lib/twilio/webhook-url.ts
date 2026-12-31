import { siteUrl } from "@/lib/site";

// The one place that decides which address Twilio calls back on. The same
// address is used to create a call and to check the signature on its callbacks,
// because Twilio signs the exact public URL it called.
//
// siteUrl() alone is not enough: it points at production even from a preview,
// so a staging call would report to the production site.
export function webhookBase(env: Record<string, string | undefined> = process.env): string {
  const explicit = env.TWILIO_WEBHOOK_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  if (env.VERCEL_ENV === "preview") {
    // The branch address outlives a redeploy, so a call in progress keeps reporting.
    const host = env.VERCEL_BRANCH_URL || env.VERCEL_URL;
    if (host) return `https://${host.replace(/^https?:\/\//, "").replace(/\/+$/, "")}`;
  }
  return siteUrl();
}

export type TwilioHook = "voice" | "agent-status" | "lead-status" | "recording";

// Only our own call id travels in the address: no numbers, no names.
export function hookUrl(hook: TwilioHook, callId: string, env?: Record<string, string | undefined>): string {
  return `${webhookBase(env)}/api/twilio/${hook}/${callId}`;
}

// The public URL Twilio signed, rebuilt from a request that may have reached us
// through a proxy with a different host.
export function signedUrl(requestUrl: string, env?: Record<string, string | undefined>): string {
  const u = new URL(requestUrl);
  return `${webhookBase(env)}${u.pathname}${u.search}`;
}
