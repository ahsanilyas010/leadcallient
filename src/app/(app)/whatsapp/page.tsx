import type { Metadata } from "next";
import Link from "next/link";
import { MessageCircle } from "lucide-react";
import { requireRole } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import { listChats } from "@/lib/actions/whatsapp";
import { isMissingSchema, waUser } from "@/lib/whatsapp/db";
import { WhatsappInbox } from "./whatsapp-inbox";

export const metadata: Metadata = { title: "WhatsApp" };

export default async function WhatsappPage({ searchParams }: { searchParams: Promise<{ chat?: string }> }) {
  const profile = await requireRole(["super_admin", "ops_manager", "team_lead", "agent"]);
  const isManager = profile.role === "super_admin" || profile.role === "ops_manager";
  const { chat } = await searchParams;

  const { data: numbers, error } = await (await waUser()).from("whatsapp_numbers").select("id, label, display_phone").order("label");
  const pending = isMissingSchema(error);

  if (!numbers?.length) {
    return (
      <div className="space-y-4 p-4 sm:p-6">
        <h2 className="font-display text-xl font-semibold text-ink">WhatsApp</h2>
        <div className="flex items-start gap-3 rounded-xl border border-line bg-white p-4 text-sm shadow-sm">
          <MessageCircle className="mt-0.5 h-4 w-4 text-muted" />
          <div>
            <div className="font-medium text-ink">
              {pending ? "WhatsApp is not switched on yet" : error ? "WhatsApp could not be loaded" : isManager ? "No WhatsApp numbers connected" : "You have no WhatsApp number yet"}
            </div>
            <p className="mt-1 text-muted">
              {pending ? (
                "The database still needs its WhatsApp update."
              ) : error ? (
                "Reload the page to try again."
              ) : isManager ? (
                <>
                  Connect your numbers to answer every chat from here.{" "}
                  <Link href="/admin/settings/whatsapp" className="font-medium text-brand-blue underline">
                    Connect WhatsApp
                  </Link>
                </>
              ) : (
                "Ask an admin to give you a number, or one of your campaigns."
              )}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const [{ chats, error: chatsError }, { data: campaigns }] = await Promise.all([
    listChats(),
    isManager
      ? (await createRealClient()).from("campaigns").select("id, name").eq("workspace_id", profile.workspace_id).neq("status", "archived").order("name")
      : Promise.resolve({ data: [] }),
  ]);

  return (
    <WhatsappInbox
      workspaceId={profile.workspace_id}
      timezone={profile.timezone}
      numbers={numbers as { id: string; label: string; display_phone: string }[]}
      initialChats={chats}
      initialError={chatsError ?? null}
      initialChatId={chat ?? null}
      campaigns={(campaigns ?? []).map((c) => ({ id: c.id, name: c.name }))}
    />
  );
}
