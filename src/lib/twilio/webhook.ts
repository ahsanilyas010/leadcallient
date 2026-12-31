import "server-only";
import twilio from "twilio";
import { getTwilioCredentials, type TwilioCredentials } from "./credentials";
import { loadTwilioCall, type TwilioCall } from "./calls";
import { signedUrl } from "./webhook-url";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Every Twilio webhook starts here. The address names one of our calls; the
// call names the company; the request must be signed with that company's own
// auth token. Anything else gets the same 403, whatever the reason.
export async function verifyTwilioWebhook(
  request: Request,
  callId: string,
): Promise<{ call: TwilioCall; creds: TwilioCredentials; params: URLSearchParams } | Response> {
  const denied = () => new Response("Forbidden", { status: 403 });
  const signature = request.headers.get("x-twilio-signature");
  if (!signature || !UUID.test(callId)) return denied();

  const call = await loadTwilioCall(callId);
  if (!call) return denied();
  const creds = await getTwilioCredentials(call.workspace_id, { requireConnected: false });
  if (!creds) return denied();

  const params = new URLSearchParams(await request.text());
  if (!twilio.validateRequest(creds.authToken, signature, signedUrl(request.url), Object.fromEntries(params))) return denied();
  if (params.get("AccountSid") !== creds.accountSid) return denied();
  return { call, creds, params };
}

export function xml(body: string): Response {
  return new Response(body, { headers: { "Content-Type": "text/xml" } });
}
