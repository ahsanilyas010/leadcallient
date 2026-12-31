"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CheckCircle2, CircleDashed, CreditCard, Loader2, Mail, MessageCircle, Phone, Video } from "lucide-react";
import { connectApiProvider, disconnectApiProvider, saveProviderDefaults } from "@/lib/actions/integrations";
import { revokeIntakeToken, rotateIntakeToken } from "@/lib/actions/intake";
import type {
  ApiKeyProvider,
  ConfigOnlyProvider,
  IntegrationProvider,
  IntegrationStatusRow,
} from "@/lib/integrations/catalog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LeadPluginsTab } from "./lead-plugins-tab";
import { ProviderPullDialog } from "./provider-pull-dialog";
import { ApiMcpTab, type ApiKeyListItem } from "./api-mcp-tab";

export interface IntegrationsHubProps {
  isManager: boolean;
  migrationPending: boolean;
  integrations: IntegrationStatusRow[];
  campaigns: { id: string; name: string; code: string | null }[];
  tokenPrefix: string | null;
  tokenLastUsedAt: string | null;
  recentEvents: {
    id: string;
    received_at: string;
    source: string | null;
    http_status: number;
    outcome: string;
    phone_last4: string | null;
    error: string | null;
    campaign_name: string | null;
  }[];
  twilio: { connected: boolean; active: boolean; lastError: string | null };
  zoom: { connected: boolean; status: string; verifiedAt: string | null; lastError: string | null };
  resend: { configured: boolean; fromEmail: string; templateCount: number };
  stripe: { configured: boolean; plan: string; billingStatus: string; seatLabel: string; hasSubscription: boolean };
  apiKeys: ApiKeyListItem[];
  apiKeysMigrationPending: boolean;
}

function StatusBadge({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return ok ? (
    <Badge variant="confirm">
      <CheckCircle2 className="mr-1 h-3 w-3" /> {yes}
    </Badge>
  ) : (
    <Badge variant="neutral">
      <CircleDashed className="mr-1 h-3 w-3" /> {no}
    </Badge>
  );
}

const selectCls =
  "h-9 w-full rounded-md border border-line bg-white px-2.5 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-brand-blue";

export function IntegrationsHub(props: IntegrationsHubProps) {
  const router = useRouter();
  const [origin, setOrigin] = useState("https://your-app.example.com");
  useEffect(() => setOrigin(window.location.origin), []);

  const [pending, startTransition] = useTransition();
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [connectModal, setConnectModal] = useState<ApiKeyProvider | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [apiDefaultCamp, setApiDefaultCamp] = useState(props.campaigns[0]?.id ?? "");
  const [pullModal, setPullModal] = useState<ApiKeyProvider | null>(null);

  const byProvider = useMemo(
    () => new Map(props.integrations.map((r) => [r.provider, r])),
    [props.integrations],
  );
  const defaultCampaignFallback = props.campaigns[0]?.id ?? "";

  function openConnect(provider: ApiKeyProvider) {
    setApiKeyInput("");
    setApiDefaultCamp(byProvider.get(provider)?.config.default_campaign_id ?? defaultCampaignFallback);
    setConnectModal(provider);
  }

  function handleConnectSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!connectModal) return;
    startTransition(async () => {
      const existingDefault = byProvider.get(connectModal)?.config.default_campaign_id ?? null;
      const res = await connectApiProvider({
        provider: connectModal,
        apiKey: apiKeyInput,
        // Preserve existing default campaign when rotating a key without changing it.
        defaultCampaignId: apiDefaultCamp ? apiDefaultCamp : existingDefault ?? undefined,
      });
      if (res.error) {
        toast.error(res.error);
        return;
      }
      toast.success(`${connectModal === "apollo" ? "Apollo.io" : "Hunter.io"} connected and verified.`);
      setConnectModal(null);
      setApiKeyInput("");
      router.refresh();
    });
  }

  function handleDisconnect(provider: IntegrationProvider, label: string) {
    if (!window.confirm(`Disconnect ${label}? The saved API key will be removed.`)) return;
    startTransition(async () => {
      const res = await disconnectApiProvider(provider);
      if (res.error) {
        toast.error(res.error);
        return;
      }
      toast.success(`${label} disconnected.`);
      router.refresh();
    });
  }

  function handleSaveDefaults(provider: ConfigOnlyProvider, campaignId: string, allowUnphoned: boolean) {
    startTransition(async () => {
      const res = await saveProviderDefaults({
        provider,
        defaultCampaignId: campaignId || null,
        allowUnphoned,
      });
      if (res.error) {
        toast.error(res.error);
        return;
      }
      toast.success("Default campaign saved.");
      router.refresh();
    });
  }

  function handleRotateToken() {
    startTransition(async () => {
      const r = await rotateIntakeToken();
      if (r.error || !r.token) {
        toast.error(r.error ?? "Could not create token.");
        return;
      }
      setFreshToken(r.token);
      toast.success(props.tokenPrefix ? "Token rotated. Update tools using the old token." : "API token created.");
      router.refresh();
    });
  }

  function handleRevokeToken() {
    if (!window.confirm("Disable the workspace webhook token? Clay, the Browser Extension, and Zapier will stop sending leads until a new token is created.")) {
      return;
    }
    startTransition(async () => {
      const r = await revokeIntakeToken();
      if (r.error) {
        toast.error(r.error);
        return;
      }
      setFreshToken(null);
      toast.success("Webhook token disabled.");
      router.refresh();
    });
  }

  return (
    <div className="space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="font-display text-xl font-semibold text-ink">Integrations &amp; Plugins</h1>
          <p className="text-sm text-muted">
            Connect lead-sourcing APIs, browser clippers, calling, and email in one place.
          </p>
        </div>
        <Button asChild variant="secondary" size="sm">
          <Link href="/admin/leads">Back to Leads</Link>
        </Button>
      </div>

      {props.migrationPending && (
        <div className="rounded-lg border border-warning/40 bg-warning-tint px-4 py-3 text-xs text-ink">
          <strong>Database setup pending (migration 125):</strong> Webhook token, Clay, Browser Extension, Zoom, Email,
          and Billing work now. Apply <code>supabase/migrations/00000000000125_workspace_integrations.sql</code> in
          Supabase to save Apollo.io / Hunter.io API keys and default campaigns.
        </div>
      )}

      <Tabs defaultValue="leads">
        <TabsList>
          <TabsTrigger value="leads">Lead Plugins &amp; Browser Tools</TabsTrigger>
          <TabsTrigger value="comms">Calling &amp; Email</TabsTrigger>
          {props.isManager && <TabsTrigger value="mcp">API &amp; MCP</TabsTrigger>}
          {props.isManager && <TabsTrigger value="billing">Billing</TabsTrigger>}
        </TabsList>

        <TabsContent value="leads" className="mt-4">
          <LeadPluginsTab
            origin={origin}
            pending={pending}
            migrationPending={props.migrationPending}
            byProvider={byProvider}
            campaigns={props.campaigns}
            tokenPrefix={props.tokenPrefix}
            tokenLastUsedAt={props.tokenLastUsedAt}
            freshToken={freshToken}
            recentEvents={props.recentEvents}
            onOpenConnect={openConnect}
            onDisconnect={handleDisconnect}
            onOpenPull={setPullModal}
            onSaveDefaults={handleSaveDefaults}
            onRotateToken={handleRotateToken}
            onRevokeToken={handleRevokeToken}
          />
        </TabsContent>

        {props.isManager && (
          <TabsContent value="mcp" className="mt-4">
            <ApiMcpTab
              origin={origin}
              isManager={props.isManager}
              migrationPending={props.apiKeysMigrationPending}
              keys={props.apiKeys}
            />
          </TabsContent>
        )}

        <TabsContent value="comms" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <span className="flex items-center gap-2">
                  <Video className="h-4 w-4" /> Zoom (Meetings API)
                </span>
                <StatusBadge ok={props.zoom.connected} yes="Connected" no={props.zoom.status} />
              </CardTitle>
              <CardDescription>Book and host Zoom meetings with leads from your own Zoom account.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-xs text-muted">
              {props.zoom.connected && props.zoom.verifiedAt && (
                <div>Last verified {new Date(props.zoom.verifiedAt).toLocaleString()}</div>
              )}
              {props.zoom.lastError && !props.zoom.connected && (
                <div className="text-danger">{props.zoom.lastError}</div>
              )}
              {props.isManager && (
                <Link href="/admin/settings/zoom" className="font-medium text-brand-blue underline">
                  {props.zoom.connected ? "Manage Zoom settings" : "Connect Zoom"}
                </Link>
              )}
            </CardContent>
          </Card>

          {props.isManager && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <MessageCircle className="h-4 w-4" /> WhatsApp
                </CardTitle>
                <CardDescription>Connect several WhatsApp numbers and answer every chat from one inbox.</CardDescription>
              </CardHeader>
              <CardContent className="text-xs">
                <Link href="/admin/settings/whatsapp" className="font-medium text-brand-blue underline">
                  WhatsApp numbers
                </Link>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <span className="flex items-center gap-2">
                  <Phone className="h-4 w-4" /> Zoom Phone (Calling)
                </span>
                <Badge variant="neutral">Configured in Zoom</Badge>
              </CardTitle>
              <CardDescription>Calls run via Zoom Phone Smart Embed inside the Dial workspace.</CardDescription>
            </CardHeader>
            {props.isManager && (
              <CardContent className="text-xs">
                <Link href="/admin/settings/zoom" className="font-medium text-brand-blue underline">
                  Zoom Phone setup checklist
                </Link>
              </CardContent>
            )}
          </Card>

          {props.isManager && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center justify-between text-base">
                  <span className="flex items-center gap-2">
                    <Phone className="h-4 w-4" /> Twilio (Calling)
                  </span>
                  <StatusBadge ok={props.twilio.connected} yes={props.twilio.active ? "In use" : "Connected"} no="Not connected" />
                </CardTitle>
                <CardDescription>Call from the browser with your own Twilio numbers, instead of Zoom Phone.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {props.twilio.lastError && <div className="text-danger">{props.twilio.lastError}</div>}
                <Link href="/admin/settings/twilio" className="font-medium text-brand-blue underline">
                  {props.twilio.connected ? "Manage Twilio settings" : "Connect Twilio"}
                </Link>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <span className="flex items-center gap-2">
                  <Mail className="h-4 w-4" /> Email (Resend)
                </span>
                <StatusBadge ok={props.resend.configured} yes="Configured" no="Not configured" />
              </CardTitle>
              <CardDescription>
                {props.resend.configured
                  ? `Sending from ${props.resend.fromEmail}.`
                  : "Email sending is not configured yet in server environment variables."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-1 text-xs text-muted">
              <div>
                {props.resend.templateCount} email template{props.resend.templateCount === 1 ? "" : "s"} saved.
              </div>
              {props.isManager && (
                <Link href="/admin/settings/email" className="font-medium text-brand-blue underline">
                  Manage email templates
                </Link>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {props.isManager && (
          <TabsContent value="billing" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center justify-between text-base">
                  <span className="flex items-center gap-2">
                    <CreditCard className="h-4 w-4" /> Billing (Stripe)
                  </span>
                  <StatusBadge ok={props.stripe.configured} yes="Configured" no="Not configured" />
                </CardTitle>
                <CardDescription>
                  Plan: {props.stripe.plan} · status: {props.stripe.billingStatus} · seats: {props.stripe.seatLabel}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-1 text-xs text-muted">
                <div>{props.stripe.hasSubscription ? "Active Stripe subscription on file." : "No Stripe subscription on file."}</div>
                <Link href="/admin/billing" className="font-medium text-brand-blue underline">
                  Open Billing
                </Link>
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>

      {/* Connect API Key Dialog */}
      <Dialog open={connectModal !== null} onOpenChange={(v) => !v && setConnectModal(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Connect {connectModal === "apollo" ? "Apollo.io" : "Hunter.io"}</DialogTitle>
            <DialogDescription>Your API key is verified live and stored encrypted in Supabase Vault.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleConnectSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="api-key-input">API Key</Label>
              <Input
                id="api-key-input"
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={connectModal === "apollo" ? "Paste Apollo API key" : "Paste Hunter.io API key"}
                required
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="api-def-camp">Default campaign (optional)</Label>
              <select
                id="api-def-camp"
                className={selectCls}
                value={apiDefaultCamp}
                onChange={(e) => setApiDefaultCamp(e.target.value)}
              >
                <option value="">Choose each time</option>
                {props.campaigns.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setConnectModal(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending || !apiKeyInput.trim()}>
                {pending && <Loader2 className="h-4 w-4 animate-spin" />} Verify &amp; Connect
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {pullModal && (
        <ProviderPullDialog
          provider={pullModal}
          open={pullModal !== null}
          onOpenChange={(v) => !v && setPullModal(null)}
          campaigns={props.campaigns}
          defaultCampaignId={byProvider.get(pullModal)?.config.default_campaign_id ?? defaultCampaignFallback}
        />
      )}
    </div>
  );
}
