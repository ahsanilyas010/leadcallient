// Shapes shared by the inbox's server actions and its screen.

export const CHAT_COLUMNS =
  "id, number_id, contact_phone, contact_name, lead_id, last_message_at, last_inbound_at, last_preview, last_direction, unread_count, leads(full_name, company_name), whatsapp_numbers(label, display_phone)";
export const MESSAGE_COLUMNS = "id, direction, type, body, media_id, media_mime, media_name, status, error, occurred_at";

export interface ChatRow {
  id: string;
  number_id: string;
  contact_phone: string | null;
  contact_name: string | null;
  lead_id: string | null;
  last_message_at: string;
  last_inbound_at: string | null;
  last_preview: string | null;
  last_direction: "in" | "out" | null;
  unread_count: number;
  leads: { full_name: string | null; company_name: string | null } | null;
  whatsapp_numbers: { label: string; display_phone: string } | null;
}

export interface ChatMessage {
  id: string;
  direction: "in" | "out";
  type: string;
  body: string | null;
  media_id: string | null;
  media_mime: string | null;
  media_name: string | null;
  status: "received" | "queued" | "sent" | "delivered" | "read" | "failed";
  error: string | null;
  occurred_at: string;
}

export const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;

export function chatTitle(c: ChatRow): string {
  return c.leads?.full_name || c.leads?.company_name || c.contact_name || c.contact_phone || "WhatsApp user";
}
