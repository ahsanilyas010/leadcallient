"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth/current-profile";
import { isMissingSchema, waAdmin, whatsappSecrets } from "@/lib/whatsapp/db";
import { listNumbers, registerNumber, subscribeApp, WhatsappError, type MetaNumber } from "@/lib/whatsapp/graph";

export interface WhatsappSettingsState {
  error?: string;
  ok?: boolean;
  message?: string;
}

const PAGE = "/admin/settings/whatsapp";
const PENDING = "WhatsApp is not switched on in the database yet (migration 135).";
const managers = () => requireRole(["super_admin", "ops_manager"]);

const connectSchema = z.object({
  waba_id: z.string().trim().regex(/^\d{6,30}$/, "The WhatsApp Business Account ID is a long number."),
  access_token: z.string().trim().min(20, "Paste the full access token.").max(1000),
  app_secret: z.string().trim().regex(/^[0-9a-f]{32}$/i, "The app secret is 32 letters and numbers."),
});

// Adds new numbers and refreshes Meta's details; labels set here are kept.
async function storeNumbers(workspaceId: string, connectionId: string, numbers: MetaNumber[]): Promise<string | null> {
  const db = waAdmin();
  if (numbers.length > 0) {
    const { error } = await db.from("whatsapp_numbers").upsert(
      numbers.map((n) => ({
        workspace_id: workspaceId,
        connection_id: connectionId,
        phone_number_id: n.id,
        display_phone: n.display_phone_number,
        label: n.verified_name || n.display_phone_number,
      })),
      { onConflict: "connection_id,phone_number_id", ignoreDuplicates: true },
    );
    if (error) return error.message;
  }
  for (const n of numbers) {
    const { error } = await db
      .from("whatsapp_numbers")
      .update({ display_phone: n.display_phone_number, verified_name: n.verified_name ?? null, quality_rating: n.quality_rating ?? null })
      .eq("connection_id", connectionId)
      .eq("phone_number_id", n.id);
    if (error) return error.message;
  }
  return null;
}

export async function connectWhatsapp(_prev: WhatsappSettingsState, formData: FormData): Promise<WhatsappSettingsState> {
  const profile = await managers();
  const parsed = connectSchema.safeParse({
    waba_id: formData.get("waba_id"),
    access_token: formData.get("access_token"),
    app_secret: formData.get("app_secret"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the details and try again." };
  const v = parsed.data;

  let numbers: MetaNumber[];
  try {
    numbers = await listNumbers(v.access_token, v.waba_id, v.app_secret);
    await subscribeApp(v.access_token, v.waba_id);
  } catch (e) {
    return { error: e instanceof WhatsappError ? e.message : "Meta could not be reached." };
  }

  const db = waAdmin();
  const { data: existing, error: findErr } = await db
    .from("whatsapp_connections")
    .select("id")
    .eq("workspace_id", profile.workspace_id)
    .eq("waba_id", v.waba_id)
    .maybeSingle();
  if (findErr) return { error: isMissingSchema(findErr) ? PENDING : "Could not save the connection." };

  let id = existing?.id as string | undefined;
  if (!id) {
    const { data, error } = await db
      .from("whatsapp_connections")
      .insert({ workspace_id: profile.workspace_id, waba_id: v.waba_id, verify_token: randomBytes(18).toString("hex") })
      .select("id")
      .single();
    if (error || !data) return { error: "Could not save the connection." };
    id = data.id as string;
  }

  const { error: secretErr } = await db.rpc("set_whatsapp_secrets", { p_connection_id: id, p_token: v.access_token, p_app_secret: v.app_secret });
  if (secretErr) return { error: "Could not save the keys." };
  const numbersErr = await storeNumbers(profile.workspace_id, id, numbers);
  if (numbersErr) return { error: "The keys were saved, but the numbers were not. Press Refresh numbers." };
  await db.from("whatsapp_connections").update({ status: "connected", verified_at: new Date().toISOString(), last_error: null }).eq("id", id);

  revalidatePath(PAGE);
  return {
    ok: true,
    message: numbers.length === 0 ? "Connected, but this account has no phone numbers yet." : `Connected. Found ${numbers.length} number${numbers.length === 1 ? "" : "s"}.`,
  };
}

async function ownConnection(workspaceId: string, id: string): Promise<{ id: string; waba_id: string } | null> {
  if (!z.string().uuid().safeParse(id).success) return null;
  const { data } = await waAdmin().from("whatsapp_connections").select("id, waba_id").eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
  return data as { id: string; waba_id: string } | null;
}

export async function refreshWhatsapp(connectionId: string): Promise<WhatsappSettingsState> {
  const profile = await managers();
  const conn = await ownConnection(profile.workspace_id, connectionId);
  if (!conn) return { error: "Connection not found." };
  const secrets = await whatsappSecrets(conn.id);
  if (!secrets) return { error: "Connect this account again first." };
  const db = waAdmin();
  try {
    const numbers = await listNumbers(secrets.token, conn.waba_id, secrets.appSecret);
    await subscribeApp(secrets.token, conn.waba_id);
    const err = await storeNumbers(profile.workspace_id, conn.id, numbers);
    if (err) return { error: "Could not save the numbers." };
    await db.from("whatsapp_connections").update({ status: "connected", verified_at: new Date().toISOString(), last_error: null }).eq("id", conn.id);
    return { ok: true, message: `Up to date: ${numbers.length} number${numbers.length === 1 ? "" : "s"}.` };
  } catch (e) {
    const msg = e instanceof WhatsappError ? e.message : "Meta could not be reached.";
    // A slow answer from Meta doesn't mean the keys are wrong.
    if (e instanceof WhatsappError && e.outcome === "refused") {
      await db.from("whatsapp_connections").update({ status: "error", last_error: msg }).eq("id", conn.id);
    }
    return { error: msg };
  } finally {
    revalidatePath(PAGE);
  }
}

export async function disconnectWhatsapp(connectionId: string): Promise<WhatsappSettingsState> {
  const profile = await managers();
  const conn = await ownConnection(profile.workspace_id, connectionId);
  if (!conn) return { error: "Connection not found." };
  const { error } = await waAdmin().rpc("clear_whatsapp_secrets", { p_connection_id: conn.id });
  if (error) return { error: "Could not disconnect." };
  revalidatePath(PAGE);
  return { ok: true, message: "Disconnected. Past chats are kept." };
}

const numberSchema = z.object({
  id: z.string().uuid(),
  label: z.string().trim().min(1, "Give the number a name.").max(60),
  isActive: z.boolean(),
  campaignIds: z.array(z.string().uuid()).max(500),
  userIds: z.array(z.string().uuid()).max(500),
});

export async function saveWhatsappNumber(input: z.input<typeof numberSchema>): Promise<WhatsappSettingsState> {
  const profile = await managers();
  const parsed = numberSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the details and try again." };
  const v = parsed.data;
  const ws = profile.workspace_id;
  const db = waAdmin();

  // Only this company's own number, campaigns and people.
  const [{ data: num }, { data: camps }, { data: people }] = await Promise.all([
    db.from("whatsapp_numbers").select("id").eq("id", v.id).eq("workspace_id", ws).maybeSingle(),
    v.campaignIds.length ? db.from("campaigns").select("id").eq("workspace_id", ws).in("id", v.campaignIds) : Promise.resolve({ data: [] }),
    v.userIds.length ? db.from("profiles").select("id").eq("workspace_id", ws).in("id", v.userIds) : Promise.resolve({ data: [] }),
  ]);
  if (!num) return { error: "Number not found." };
  const campaignIds = (camps ?? []).map((c) => c.id as string);
  const userIds = (people ?? []).map((p) => p.id as string);

  // Add the new choices before removing the old ones, so a failure half way
  // never leaves agents locked out.
  const steps = [
    () => db.from("whatsapp_numbers").update({ label: v.label, is_active: v.isActive }).eq("id", v.id),
    ...(campaignIds.length
      ? [() => db.from("whatsapp_number_campaigns").upsert(campaignIds.map((c) => ({ number_id: v.id, campaign_id: c, workspace_id: ws })), { onConflict: "number_id,campaign_id" })]
      : []),
    ...(userIds.length
      ? [() => db.from("whatsapp_number_agents").upsert(userIds.map((u) => ({ number_id: v.id, user_id: u, workspace_id: ws })), { onConflict: "number_id,user_id" })]
      : []),
    () => {
      const q = db.from("whatsapp_number_campaigns").delete().eq("number_id", v.id);
      return campaignIds.length ? q.not("campaign_id", "in", `(${campaignIds.join(",")})`) : q;
    },
    () => {
      const q = db.from("whatsapp_number_agents").delete().eq("number_id", v.id);
      return userIds.length ? q.not("user_id", "in", `(${userIds.join(",")})`) : q;
    },
  ];
  for (const step of steps) {
    const { error } = await step();
    if (error) return { error: "Could not save every change. Try again." };
  }
  revalidatePath(PAGE);
  revalidatePath("/whatsapp");
  return { ok: true, message: "Saved." };
}

export async function activateWhatsappNumber(numberId: string, pin: string): Promise<WhatsappSettingsState> {
  const profile = await managers();
  if (!z.string().uuid().safeParse(numberId).success) return { error: "Number not found." };
  if (!/^\d{6}$/.test(pin)) return { error: "The PIN is 6 digits." };
  const { data } = await waAdmin()
    .from("whatsapp_numbers")
    .select("phone_number_id, connection_id")
    .eq("id", numberId)
    .eq("workspace_id", profile.workspace_id)
    .maybeSingle();
  if (!data) return { error: "Number not found." };
  const secrets = await whatsappSecrets(data.connection_id as string);
  if (!secrets) return { error: "Connect this account again first." };
  try {
    await registerNumber(secrets.token, data.phone_number_id as string, pin);
    return { ok: true, message: "The number is active. Keep the PIN somewhere safe." };
  } catch (e) {
    return { error: e instanceof WhatsappError ? e.message : "Meta could not be reached." };
  }
}
