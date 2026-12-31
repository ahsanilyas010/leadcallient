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

// Vercel puts a login in front of previews, which would block Twilio. Its
// "Protection Bypass for Automation" secret, when switched on, opens the door
// for our callbacks. Previews only: production is public and must not carry it.
// The result holds a secret, so never log these addresses.
function bypassQuery(env: Record<string, string | undefined>): string {
  const secret = env.VERCEL_ENV === "preview" ? env.VERCEL_AUTOMATION_BYPASS_SECRET : undefined;
  return secret ? `?x-vercel-protection-bypass=${encodeURIComponent(secret)}` : "";
}

export type TwilioHook = "voice" | "agent-status" | "lead-status" | "recording";

// Only our own call id travels in the address: no numbers, no names.
export function hookUrl(hook: TwilioHook, callId: string, env: Record<string, string | undefined> = process.env): string {
  return `${webhookBase(env)}/api/twilio/${hook}/${callId}${bypassQuery(env)}`;
}

// The public URL Twilio signed, rebuilt from a request that may have reached us
// through a proxy with a different host. Only the path is taken from it: our
// addresses have no query but the bypass, which Vercel may strip on the way in.
export function signedUrl(requestUrl: string, env: Record<string, string | undefined> = process.env): string {
  return `${webhookBase(env)}${new URL(requestUrl).pathname}${bypassQuery(env)}`;
}
