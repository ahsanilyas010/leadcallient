import { createHmac, timingSafeEqual } from "node:crypto";

// Reads what Meta posts to the WhatsApp webhook. Pure functions, no I/O.

export interface InboundMessage {
  phoneNumberId: string;
  wamid: string;
  // E.164 with "+". Null when WhatsApp hides the number (people with usernames).
  phone: string | null;
  userId: string | null;
  name: string | null;
  type: string;
  body: string | null;
  mediaId: string | null;
  mediaMime: string | null;
  mediaName: string | null;
  occurredAt: string;
  meta: Record<string, string>;
}

export interface SeenNumber {
  phoneNumberId: string;
  displayPhone: string;
}

export interface StatusUpdate {
  phoneNumberId: string;
  wamid: string;
  // Our own message id, echoed back by Meta.
  messageId: string | null;
  status: string;
  error: string | null;
}

export function validSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest();
  const given = Buffer.from(header.slice(7), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEDIA_TYPES = ["image", "video", "audio", "document", "sticker"];

function toE164(v: unknown): string | null {
  const digits = (str(v) ?? "").replace(/\D/g, "");
  return digits.length >= 6 && digits.length <= 15 ? `+${digits}` : null;
}

function toIso(v: unknown): string {
  const s = Number(v);
  return new Date(Number.isFinite(s) && s > 0 ? s * 1000 : Date.now()).toISOString();
}

// The words to show for a message, whatever its type.
function bodyOf(type: string, m: Obj): string | null {
  const part = obj(m[type]);
  switch (type) {
    case "text":
      return str(part.body);
    case "button":
      return str(part.text);
    case "interactive":
      return str(obj(part.button_reply).title) ?? str(obj(part.list_reply).title);
    case "reaction":
      return str(part.emoji) ? `Reacted ${part.emoji}` : "Removed a reaction";
    case "location": {
      const where = [str(part.name), str(part.address)].filter(Boolean).join(", ");
      return where || (part.latitude != null ? `${part.latitude}, ${part.longitude}` : null);
    }
    case "contacts": {
      const names = (Array.isArray(m.contacts) ? m.contacts : []).map((c) => str(obj(obj(c).name).formatted_name)).filter(Boolean);
      return names.join(", ") || null;
    }
    default:
      return str(part.caption);
  }
}

export function parseWebhook(payload: unknown): { messages: InboundMessage[]; statuses: StatusUpdate[]; numbers: SeenNumber[] } {
  const numbers = new Map<string, SeenNumber>();
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];

  for (const entry of list(obj(payload).entry)) {
    for (const change of list(entry.changes)) {
      if (change.field !== "messages") continue;
      const value = obj(change.value);
      const metadata = obj(value.metadata);
      const phoneNumberId = str(metadata.phone_number_id);
      if (!phoneNumberId) continue;
      const shown = str(metadata.display_phone_number);
      numbers.set(phoneNumberId, { phoneNumberId, displayPhone: toE164(shown) ?? shown ?? phoneNumberId });
      const contacts = list(value.contacts);

      const meta: Record<string, string> = {};
      for (const [k, v] of Object.entries({ waba_id: entry.id, waac_id: metadata.waac_id ?? value.waac_id, cs_id: metadata.cs_id ?? value.cs_id })) {
        const s = str(v);
        if (s) meta[k] = s;
      }

      for (const m of list(value.messages)) {
        const wamid = str(m.id);
        const type = str(m.type) ?? "unknown";
        // Group chats and "this person changed their number" notices are not
        // one-to-one messages.
        if (!wamid || type === "system" || str(m.group_id)) continue;
        const phone = toE164(m.from);
        const userId = str(m.from_user_id);
        if (!phone && !userId) continue;
        const contact =
          contacts.find((c) => (userId && c.user_id === userId) || (str(m.from) && c.wa_id === m.from)) ?? (contacts.length === 1 ? contacts[0] : {});
        const profile = obj(contact.profile);
        const media = MEDIA_TYPES.includes(type) ? obj(m[type]) : {};
        messages.push({
          phoneNumberId,
          wamid,
          phone,
          userId,
          name: str(profile.name) ?? str(profile.username),
          type,
          body: bodyOf(type, m),
          mediaId: str(media.id),
          mediaMime: str(media.mime_type),
          mediaName: str(media.filename),
          occurredAt: toIso(m.timestamp),
          meta,
        });
      }

      for (const s of list(value.statuses)) {
        const wamid = str(s.id);
        const status = str(s.status);
        if (!wamid || !status) continue;
        const err = list(s.errors)[0];
        const ours = str(s.biz_opaque_callback_data);
        statuses.push({
          phoneNumberId,
          wamid,
          messageId: ours && UUID.test(ours) ? ours : null,
          status,
          error: err ? (str(obj(err.error_data).details) ?? str(err.title) ?? str(err.message)) : null,
        });
      }
    }
  }
  return { messages, statuses, numbers: [...numbers.values()] };
}
