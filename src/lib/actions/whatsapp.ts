"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireProfile } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import { captureException } from "@/lib/error-tracking";
import { createManualLead } from "@/lib/actions/leads";
import { isMissingSchema, waAdmin, waUser, whatsappSecrets } from "@/lib/whatsapp/db";
import { sendText, WhatsappError } from "@/lib/whatsapp/graph";
import { CHAT_COLUMNS, MESSAGE_COLUMNS, type ChatMessage, type ChatRow } from "@/lib/whatsapp/types";

const INBOX_ROLES = ["super_admin", "ops_manager", "team_lead", "agent"];
const MANAGERS = ["super_admin", "ops_manager"];
const uuid = z.string().uuid();

async function inboxProfile() {
  const profile = await requireProfile();
  return INBOX_ROLES.includes(profile.role) ? profile : null;
}

// Reads below go through row-level security: a person only ever gets chats on
// numbers they may use.
export async function listChats(numberId?: string | null): Promise<{ chats: ChatRow[]; error?: string }> {
  if (!(await inboxProfile())) return { chats: [] };
  const supabase = await waUser();
  let q = supabase.from("whatsapp_conversations").select(CHAT_COLUMNS).order("last_message_at", { ascending: false }).limit(200);
  if (numberId && uuid.safeParse(numberId).success) q = q.eq("number_id", numberId);
  const { data, error } = await q;
  if (error) return { chats: [], error: "The chats could not be loaded." };
  return { chats: (data ?? []) as unknown as ChatRow[] };
}

export async function openChat(chatId: string): Promise<{ chat?: ChatRow; messages: ChatMessage[]; error?: string }> {
  if (!(await inboxProfile()) || !uuid.safeParse(chatId).success) return { messages: [], error: "Chat not found." };
  const supabase = await waUser();
  const [{ data: chat }, { data: rows, error }] = await Promise.all([
    supabase.from("whatsapp_conversations").select(CHAT_COLUMNS).eq("id", chatId).maybeSingle(),
    supabase.from("whatsapp_messages").select(MESSAGE_COLUMNS).eq("conversation_id", chatId).order("occurred_at", { ascending: false }).order("created_at", { ascending: false }).limit(200),
  ]);
  if (!chat) return { messages: [], error: "Chat not found." };
  if (error) return { messages: [], error: "The messages could not be loaded." };
  const c = chat as unknown as ChatRow;
  if (c.unread_count > 0) {
    await waAdmin().from("whatsapp_conversations").update({ unread_count: 0 }).eq("id", c.id);
    c.unread_count = 0;
  }
  return { chat: c, messages: ((rows ?? []) as unknown as ChatMessage[]).reverse() };
}

export async function sendWhatsappReply(chatId: string, text: string): Promise<{ ok?: boolean; error?: string }> {
  const profile = await inboxProfile();
  if (!profile || !uuid.safeParse(chatId).success) return { error: "Chat not found." };
  const body = text.trim();
  if (!body) return { error: "Write a message first." };
  if (body.length > 4096) return { error: "WhatsApp messages can be at most 4,096 characters." };

  const supabase = await waUser();
  const { data } = await supabase
    .from("whatsapp_conversations")
    .select("id, contact_phone, contact_user_id, whatsapp_numbers(phone_number_id, connection_id)")
    .eq("id", chatId)
    .maybeSingle();
  const chat = data as unknown as {
    contact_phone: string | null;
    contact_user_id: string | null;
    whatsapp_numbers: { phone_number_id: string; connection_id: string } | null;
  } | null;
  if (!chat?.whatsapp_numbers) return { error: "Chat not found." };
  const secrets = await whatsappSecrets(chat.whatsapp_numbers.connection_id);
  if (!secrets) return { error: "This WhatsApp number is not connected." };

  // The database checks the 24-hour window and opt-outs in the same step.
  const db = waAdmin();
  const { data: messageId, error } = await db.rpc("whatsapp_queue_reply", { p_conversation_id: chatId, p_user_id: profile.id, p_body: body });
  if (error || typeof messageId !== "string") {
    return { error: error?.code === "P0001" ? error.message : "The message could not be sent." };
  }

  try {
    const wamid = await sendText(secrets.token, {
      phoneNumberId: chat.whatsapp_numbers.phone_number_id,
      phone: chat.contact_phone,
      userId: chat.contact_user_id,
      body,
      messageId,
    });
    // A delivery update may already have arrived: only move on from queued.
    await db.from("whatsapp_messages").update({ wamid }).eq("id", messageId).is("wamid", null);
    await db.from("whatsapp_messages").update({ status: "sent" }).eq("id", messageId).eq("status", "queued");
    return { ok: true };
  } catch (e) {
    const known = e instanceof WhatsappError;
    if (!known) captureException(e, { where: "whatsapp.send" });
    if (known && e.outcome === "refused") {
      await db.from("whatsapp_messages").update({ status: "failed", error: e.message }).eq("id", messageId);
      return { error: e.message };
    }
    // It may have gone out. Leave it queued: Meta's delivery update settles it.
    return { error: "Meta did not confirm this message. Wait for its tick before sending it again." };
  }
}

// A person who wrote in but isn't a lead yet.
export async function addChatAsLead(chatId: string, campaignId: string): Promise<{ ok?: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!MANAGERS.includes(profile.role)) return { error: "Only an admin can add leads." };
  if (!uuid.safeParse(chatId).success || !uuid.safeParse(campaignId).success) return { error: "Choose a campaign." };
  const supabase = await waUser();
  const { data } = await supabase.from("whatsapp_conversations").select("contact_phone, contact_name, lead_id").eq("id", chatId).maybeSingle();
  const chat = data as { contact_phone: string | null; contact_name: string | null; lead_id: string | null } | null;
  if (!chat) return { error: "Chat not found." };
  if (chat.lead_id) return { error: "This chat already belongs to a lead." };
  if (!chat.contact_phone) return { error: "WhatsApp hides this person's phone number. Ask them for it, then add the lead by hand." };

  const form = new FormData();
  form.set("campaign_id", campaignId);
  form.set("phone", chat.contact_phone);
  form.set("first_name", (chat.contact_name ?? "").slice(0, 80));
  const res = await createManualLead({}, form);
  if (res.error) return { error: res.error };

  const { data: lead } = await (await createRealClient())
    .from("leads")
    .select("id")
    .eq("workspace_id", profile.workspace_id)
    .eq("campaign_id", campaignId)
    .eq("phone_e164", chat.contact_phone)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  // If this doesn't stick, the person's next message links the chat.
  if (lead) await waAdmin().from("whatsapp_conversations").update({ lead_id: lead.id }).eq("id", chatId).is("lead_id", null);
  revalidatePath("/whatsapp");
  return { ok: true };
}

// The WhatsApp button on a lead: the lead's chat here when there is one,
// otherwise the agent's own WhatsApp.
export async function whatsappLinkForLead(leadId: string): Promise<{ url?: string; error?: string }> {
  const profile = await inboxProfile();
  if (!profile || !uuid.safeParse(leadId).success) return { error: "Lead not found." };
  const { data: lead } = await (await createRealClient())
    .from("leads")
    .select("id, phone_e164, phone_hash")
    .eq("id", leadId)
    .is("deleted_at", null)
    .maybeSingle();
  if (!lead?.phone_e164) return { error: "This lead has no phone number." };

  const db = waAdmin();
  const { data: blocked, error } = await db.rpc("whatsapp_is_blocked", { p_workspace_id: profile.workspace_id, p_phone_hash: lead.phone_hash, p_user_id: null });
  if (error) return { error: isMissingSchema(error) ? "WhatsApp is not switched on in the database yet." : "Could not check this lead. Try again." };
  if (blocked) return { error: "This person has asked not to be contacted." };

  const { data: chat } = await (await waUser())
    .from("whatsapp_conversations")
    .select("id")
    .eq("contact_phone_hash", lead.phone_hash)
    .order("last_message_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (chat) return { url: `/whatsapp?chat=${chat.id}` };

  await db.from("whatsapp_opens").insert({ workspace_id: profile.workspace_id, lead_id: lead.id, user_id: profile.id });
  return { url: `https://wa.me/${lead.phone_e164.replace(/\D/g, "")}` };
}
