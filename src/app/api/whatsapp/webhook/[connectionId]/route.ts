import { createHash, timingSafeEqual } from "node:crypto";
import { captureException } from "@/lib/error-tracking";
import { waAdmin, whatsappSecrets } from "@/lib/whatsapp/db";
import { parseWebhook, validSignature } from "@/lib/whatsapp/webhook";

// Meta posts incoming WhatsApp messages and delivery updates here. Each
// connection has its own address, so its own app secret checks the signature.

export const runtime = "nodejs";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Meta's payloads are at most 3 MB.
const MAX_BYTES = 3 * 1024 * 1024;

type Ctx = { params: Promise<{ connectionId: string }> };

function same(a: string, b: string): boolean {
  const h = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(h(a), h(b));
}

// Meta checks the address once, when it is saved in the app's settings.
export async function GET(req: Request, { params }: Ctx) {
  const { connectionId } = await params;
  const q = new URL(req.url).searchParams;
  const token = q.get("hub.verify_token");
  if (!UUID.test(connectionId) || q.get("hub.mode") !== "subscribe" || !token) return new Response("Not found", { status: 404 });

  const db = waAdmin();
  const { data } = await db.from("whatsapp_connections").select("verify_token").eq("id", connectionId).maybeSingle();
  if (!data || !same(token, data.verify_token as string)) return new Response("Forbidden", { status: 403 });

  await db.from("whatsapp_connections").update({ webhook_verified_at: new Date().toISOString() }).eq("id", connectionId);
  return new Response(q.get("hub.challenge") ?? "", { headers: { "Content-Type": "text/plain" } });
}

export async function POST(req: Request, { params }: Ctx) {
  const { connectionId } = await params;
  if (!UUID.test(connectionId)) return new Response("Not found", { status: 404 });
  const signature = req.headers.get("x-hub-signature-256");
  if (!signature || Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) return new Response("Bad request", { status: 400 });

  const raw = await req.text();
  const secrets = await whatsappSecrets(connectionId);
  if (!secrets || !validSignature(raw, signature, secrets.appSecret)) return new Response("Forbidden", { status: 403 });

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  const { messages, statuses, numbers } = parseWebhook(payload);
  const db = waAdmin();
  let failed = false;

  // A number added in Meta after the last refresh here: take it in, so its
  // messages are kept. Until an admin assigns it, only managers see it.
  if (messages.length > 0) {
    const { data: conn } = await db.from("whatsapp_connections").select("workspace_id").eq("id", connectionId).maybeSingle();
    if (conn) {
      const { error } = await db.from("whatsapp_numbers").upsert(
        numbers.map((n) => ({
          workspace_id: conn.workspace_id,
          connection_id: connectionId,
          phone_number_id: n.phoneNumberId,
          display_phone: n.displayPhone,
          label: n.displayPhone,
        })),
        { onConflict: "connection_id,phone_number_id", ignoreDuplicates: true },
      );
      if (error) captureException(new Error(error.message), { where: "whatsapp.numbers", connectionId, code: error.code });
    }
  }

  // In order, so a chat's messages are stored as they were sent.
  for (const m of messages) {
    const { error } = await db.rpc("whatsapp_record_inbound", {
      p_connection_id: connectionId,
      p_phone_number_id: m.phoneNumberId,
      p_wamid: m.wamid,
      p_from_phone: m.phone,
      p_from_user_id: m.userId,
      p_name: m.name,
      p_type: m.type,
      p_body: m.body,
      p_media_id: m.mediaId,
      p_media_mime: m.mediaMime,
      p_media_name: m.mediaName,
      p_occurred_at: m.occurredAt,
      p_meta: m.meta,
    });
    if (error) {
      failed = true;
      captureException(new Error(error.message), { where: "whatsapp.inbound", connectionId, code: error.code });
    }
  }
  for (const s of statuses) {
    const { error } = await db.rpc("whatsapp_record_status", {
      p_connection_id: connectionId,
      p_phone_number_id: s.phoneNumberId,
      p_wamid: s.wamid,
      p_message_id: s.messageId,
      p_status: s.status,
      p_error: s.error,
    });
    if (error) {
      failed = true;
      captureException(new Error(error.message), { where: "whatsapp.status", connectionId, code: error.code });
    }
  }

  // Anything but 200 makes Meta send it again; what was stored is skipped then.
  return failed ? new Response("Try again", { status: 500 }) : Response.json({ received: true });
}
