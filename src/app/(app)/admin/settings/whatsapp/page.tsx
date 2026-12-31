import type { Metadata } from "next";
import { headers } from "next/headers";
import { requireRole } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import { fmtDateTime } from "@/lib/format";
import { isMissingSchema, waUser } from "@/lib/whatsapp/db";
import { Badge } from "@/components/ui/badge";
import { CopyField } from "../zoom/zoom-settings-form";
import { ConnectForm, ConnectionActions, NumberCard } from "./whatsapp-settings-form";

export const metadata: Metadata = { title: "WhatsApp numbers", robots: { index: false, follow: false } };

interface ConnectionRow {
  id: string;
  waba_id: string;
  status: "disconnected" | "connected" | "error";
  verify_token: string;
  webhook_verified_at: string | null;
  last_error: string | null;
}
interface NumberRow {
  id: string;
  connection_id: string;
  display_phone: string;
  verified_name: string | null;
  label: string;
  quality_rating: string | null;
  is_active: boolean;
}

export default async function WhatsappSettingsPage() {
  const profile = await requireRole(["super_admin", "ops_manager"]);
  const [wa, supabase, h] = await Promise.all([waUser(), createRealClient(), headers()]);
  const ws = profile.workspace_id;
  const [conns, nums, numCampaigns, numAgents, { data: campaigns }, { data: people }] = await Promise.all([
    wa.from("whatsapp_connections").select("id, waba_id, status, verify_token, webhook_verified_at, last_error").eq("workspace_id", ws).order("created_at"),
    wa.from("whatsapp_numbers").select("id, connection_id, display_phone, verified_name, label, quality_rating, is_active").eq("workspace_id", ws).order("label"),
    wa.from("whatsapp_number_campaigns").select("number_id, campaign_id").eq("workspace_id", ws),
    wa.from("whatsapp_number_agents").select("number_id, user_id").eq("workspace_id", ws),
    supabase.from("campaigns").select("id, name").eq("workspace_id", ws).neq("status", "archived").order("name"),
    supabase.from("profiles").select("id, full_name").eq("workspace_id", ws).eq("role", "agent").eq("is_active", true).order("full_name"),
  ]);

  const pending = isMissingSchema(conns.error);
  const failed = !pending && [conns, nums, numCampaigns, numAgents].some((r) => r.error);
  const connections = (conns.data ?? []) as unknown as ConnectionRow[];
  const numbers = (nums.data ?? []) as unknown as NumberRow[];

  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const site = `${h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")}://${host}`;

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-ink">WhatsApp numbers</h1>
        <p className="mt-1 text-sm text-muted">Connect your WhatsApp numbers through Meta, then choose who answers each one.</p>
      </div>

      {(pending || failed) && (
        <p role="alert" className="rounded-xl border border-line bg-white p-4 text-sm text-ink shadow-sm">
          {pending ? "WhatsApp is not switched on yet. The database still needs migration 135." : "Some settings could not be loaded. Reload the page before you change anything."}
        </p>
      )}

      {!failed &&
        connections.map((c) => (
          <section key={c.id} className="space-y-4 rounded-2xl border border-line bg-white p-6 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink">
                Business account <span className="font-mono">{c.waba_id}</span>
              </h2>
              <Badge variant={c.status === "connected" ? "confirm" : c.status === "error" ? "danger" : "neutral"}>
                {c.status === "connected" ? "Connected" : c.status === "error" ? "Needs attention" : "Disconnected"}
              </Badge>
            </div>
            {c.last_error && <p className="text-sm text-danger">{c.last_error}</p>}

            {c.status !== "disconnected" && (
              <div className="space-y-2 rounded-xl border border-line bg-canvas p-4 text-sm text-muted">
                <p className="font-medium text-ink">
                  {c.webhook_verified_at
                    ? `Meta checked this address on ${fmtDateTime(c.webhook_verified_at, profile.timezone)}.`
                    : "One step left: tell Meta where to send messages."}
                </p>
                <p>
                  In your Meta app, open WhatsApp &gt; Configuration. Paste these two values, then turn on the <strong>messages</strong> field.
                </p>
                <div>
                  Callback URL
                  <CopyField value={`${site}/api/whatsapp/webhook/${c.id}`} />
                </div>
                <div>
                  Verify token
                  <CopyField value={c.verify_token} />
                </div>
              </div>
            )}

            <div className="space-y-3">
              {numbers
                .filter((n) => n.connection_id === c.id)
                .map((n) => (
                  <NumberCard
                    key={n.id}
                    number={{ id: n.id, label: n.label, displayPhone: n.display_phone, verifiedName: n.verified_name, quality: n.quality_rating, isActive: n.is_active }}
                    connected={c.status !== "disconnected"}
                    campaigns={(campaigns ?? []).map((x) => ({ id: x.id, name: x.name }))}
                    agents={(people ?? []).map((x) => ({ id: x.id, name: x.full_name }))}
                    campaignIds={((numCampaigns.data ?? []) as { number_id: string; campaign_id: string }[]).filter((x) => x.number_id === n.id).map((x) => x.campaign_id)}
                    userIds={((numAgents.data ?? []) as { number_id: string; user_id: string }[]).filter((x) => x.number_id === n.id).map((x) => x.user_id)}
                  />
                ))}
            </div>
            <ConnectionActions connectionId={c.id} connected={c.status !== "disconnected"} />
          </section>
        ))}

      {!pending && !failed && (
        <section className="space-y-4 rounded-2xl border border-line bg-white p-6 shadow-sm">
          <h2 className="text-sm font-semibold text-ink">{connections.length ? "Add an account or replace its keys" : "Connect WhatsApp"}</h2>
          <ConnectForm />
          <div className="border-t border-line pt-4">
            <h3 className="text-sm font-medium text-ink">Where to find these</h3>
            <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm text-muted">
              <li>
                At{" "}
                <a className="underline" href="https://developers.facebook.com/apps" target="_blank" rel="noopener noreferrer">
                  Meta for Developers
                </a>
                , create a business app and add WhatsApp to it.
              </li>
              <li>
                Add your phone numbers in WhatsApp Manager. A number must not be in use in the WhatsApp or WhatsApp Business app.
              </li>
              <li>
                In Business settings &gt; System users, create an admin system user, give it your app and WhatsApp account, and generate a token that never
                expires with <span className="font-mono text-xs text-ink">whatsapp_business_messaging</span> and{" "}
                <span className="font-mono text-xs text-ink">whatsapp_business_management</span>.
              </li>
              <li>The app secret is in your app under App settings &gt; Basic.</li>
              <li>Add a payment method in WhatsApp Manager. Meta bills you directly for messages.</li>
            </ol>
          </div>
        </section>
      )}
    </div>
  );
}
