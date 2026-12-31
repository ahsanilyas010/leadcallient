import "server-only";
import { createHmac } from "node:crypto";

// Meta's WhatsApp Cloud API. Each company brings its own Meta app and token.

const VERSION = process.env.WHATSAPP_GRAPH_VERSION || "v26.0";
const BASE = `https://graph.facebook.com/${VERSION}`;
const TIMEOUT_MS = 15_000;

export class WhatsappError extends Error {
  // "unknown": no answer came back, so the request may or may not have worked.
  constructor(
    message: string,
    readonly outcome: "refused" | "unknown" = "refused",
  ) {
    super(message);
  }
}

async function call<T>(token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/${path}`, {
      method: init.method ?? "GET",
      headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    throw new WhatsappError("Meta did not answer in time.", "unknown");
  }
  const json = (await res.json().catch(() => null)) as { error?: { code?: number; message?: string; error_user_msg?: string; error_data?: { details?: string } } } | null;
  if (!res.ok || json?.error) {
    const e = json?.error;
    if (e?.code === 190) throw new WhatsappError("Meta rejected the access token. Create a new permanent token and save it again.");
    const detail = e?.error_data?.details ?? e?.error_user_msg ?? e?.message;
    throw new WhatsappError(detail ? `Meta: ${detail}` : `Meta answered with an error (${res.status}).`, res.status >= 500 ? "unknown" : "refused");
  }
  if (!json) throw new WhatsappError("Meta sent an answer that could not be read.", "unknown");
  return json as T;
}

export interface MetaNumber {
  id: string;
  display_phone_number: string;
  verified_name?: string;
  quality_rating?: string;
}

// With the app secret, Meta also checks that the secret belongs to the token.
export async function listNumbers(token: string, wabaId: string, appSecret?: string): Promise<MetaNumber[]> {
  const proof = appSecret ? `&appsecret_proof=${createHmac("sha256", appSecret).update(token).digest("hex")}` : "";
  const out = await call<{ data?: MetaNumber[] }>(
    token,
    `${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating&limit=100${proof}`,
  );
  return out.data ?? [];
}

// Tells Meta to send this account's messages to the app's webhook.
export async function subscribeApp(token: string, wabaId: string): Promise<void> {
  await call(token, `${encodeURIComponent(wabaId)}/subscribed_apps`, { method: "POST" });
}

// Turns a number on for the Cloud API. The PIN becomes its two-step PIN.
export async function registerNumber(token: string, phoneNumberId: string, pin: string): Promise<void> {
  await call(token, `${encodeURIComponent(phoneNumberId)}/register`, { method: "POST", body: { messaging_product: "whatsapp", pin } });
}

export async function sendText(
  token: string,
  input: { phoneNumberId: string; phone: string | null; userId: string | null; body: string; messageId: string },
): Promise<string> {
  const to = input.phone ? { to: input.phone.replace(/\D/g, "") } : { recipient: input.userId };
  const out = await call<{ messages?: { id?: string }[] }>(token, `${encodeURIComponent(input.phoneNumberId)}/messages`, {
    method: "POST",
    body: {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      ...to,
      type: "text",
      text: { body: input.body },
      biz_opaque_callback_data: input.messageId,
    },
  });
  const id = out.messages?.[0]?.id;
  if (!id) throw new WhatsappError("Meta did not confirm the message.", "unknown");
  return id;
}

// The token goes only to Meta's own hosts, whatever address comes back.
const MEDIA_HOST = /(^|\.)(fbsbx\.com|fbcdn\.net|facebook\.com|whatsapp\.net)$/;

export async function openMedia(token: string, mediaId: string): Promise<Response> {
  const { url } = await call<{ url?: string }>(token, encodeURIComponent(mediaId));
  const target = url ? new URL(url) : null;
  if (!target || target.protocol !== "https:" || !MEDIA_HOST.test(target.hostname)) throw new WhatsappError("Meta has no file for this message.");
  const res = await fetch(target, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000), cache: "no-store" });
  if (!res.ok || !res.body) throw new WhatsappError("This file is no longer available from WhatsApp.");
  return res;
}
