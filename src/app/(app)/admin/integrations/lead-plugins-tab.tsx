"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  CheckCircle2,
  CircleDashed,
  Copy,
  Download,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  Plug,
  Search,
  Sparkles,
  Trash2,
  Webhook,
} from "lucide-react";
import type {
  ApiKeyProvider,
  ConfigOnlyProvider,
  IntegrationProvider,
  IntegrationStatusRow,
} from "@/lib/integrations/catalog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { fmtDateTime } from "@/lib/format";

const selectCls =
  "h-9 w-full rounded-md border border-line bg-white px-2.5 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-brand-blue";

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

function copyText(text: string, label: string) {
  void navigator.clipboard.writeText(text);
  toast.success(`${label} copied`);
}

export function LeadPluginsTab({
  origin,
  pending,
  migrationPending,
  byProvider,
  campaigns,
  tokenPrefix,
  tokenLastUsedAt,
  freshToken,
  recentEvents,
  onOpenConnect,
  onDisconnect,
  onOpenPull,
  onSaveDefaults,
  onRotateToken,
  onRevokeToken,
}: {
  origin: string;
  pending: boolean;
  migrationPending: boolean;
  byProvider: Map<IntegrationProvider, IntegrationStatusRow>;
  campaigns: { id: string; name: string; code: string | null }[];
  tokenPrefix: string | null;
  tokenLastUsedAt: string | null;
  freshToken: string | null;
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
  onOpenConnect: (provider: ApiKeyProvider) => void;
  onDisconnect: (provider: IntegrationProvider, label: string) => void;
  onOpenPull: (provider: ApiKeyProvider) => void;
  onSaveDefaults: (provider: ConfigOnlyProvider, campaignId: string, allowUnphoned: boolean) => void;
  onRotateToken: () => void;
  onRevokeToken: () => void;
}) {
  const apollo = byProvider.get("apollo");
  const hunter = byProvider.get("hunter");
  const clay = byProvider.get("clay");
  const clipper = byProvider.get("browser_clipper");
  const webhook = byProvider.get("webhook");

  const defaultCampaignFallback = campaigns[0]?.id ?? "";
  const [clayCampaign, setClayCampaign] = useState(
    clay?.config.default_campaign_id ?? webhook?.config.default_campaign_id ?? defaultCampaignFallback,
  );
  const [clayAllowUnphoned, setClayAllowUnphoned] = useState(Boolean(clay?.config.allow_unphoned));
  const [clipperCampaign, setClipperCampaign] = useState(
    clipper?.config.default_campaign_id ?? defaultCampaignFallback,
  );
  const [clipperAllowUnphoned, setClipperAllowUnphoned] = useState(Boolean(clipper?.config.allow_unphoned));

  const endpoint = `${origin}/api/leads/inbound`;

  const claySample = useMemo(() => {
    const camp = campaigns.find((c) => c.id === clayCampaign);
    return JSON.stringify(
      {
        source: "clay",
        campaign_id: camp?.code ?? camp?.id ?? "<CAMPAIGN_ID>",
        first_name: "{{first_name}}",
        last_name: "{{last_name}}",
        phone: "{{phone}}",
        email: "{{work_email}}",
        company: "{{company_name}}",
        title: "{{job_title}}",
        linkedin_url: "{{linkedin_url}}",
        allow_unphoned: true,
        consent: true,
        consent_text: "Confirmed contact consent or lawful basis wording from your source.",
      },
      null,
      2,
    );
  }, [campaigns, clayCampaign]);

  return (
    <div className="space-y-4">
      {/* Direct API Lead Sources */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between text-base">
              <span className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-brand-blue" /> Apollo.io (Names &amp; Emails)
              </span>
              <StatusBadge ok={apollo?.status === "connected"} yes="Connected" no="Not connected" />
            </CardTitle>
            <CardDescription>
              Search B2B contacts by title, domain, or location and enrich full names &amp; verified emails into Contacts
              awaiting phone. For direct phone numbers from Apollo, push via Clay.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {apollo?.status === "connected" ? (
              <>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  <span>Key: <code>{apollo.secret_hint ?? "saved"}</code></span>
                  {apollo.last_synced_at && <span>Last pull: {fmtDateTime(apollo.last_synced_at)}</span>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => onOpenPull("apollo")}>
                    <Search className="h-3.5 w-3.5" /> Search &amp; pull leads
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => onOpenConnect("apollo")}>
                    Update key
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => onDisconnect("apollo", "Apollo.io")} disabled={pending}>
                    <Trash2 className="h-3.5 w-3.5" /> Disconnect
                  </Button>
                </div>
              </>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={() => onOpenConnect("apollo")} disabled={migrationPending}>
                  <Plug className="h-3.5 w-3.5" /> Connect Apollo API
                </Button>
                <a
                  href="https://app.apollo.io/#/settings/integrations/api"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-brand-blue hover:underline"
                >
                  Get API key <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between text-base">
              <span className="flex items-center gap-2">
                <Search className="h-4 w-4 text-brand-blue" /> Hunter.io
              </span>
              <StatusBadge ok={hunter?.status === "connected"} yes="Connected" no="Not connected" />
            </CardTitle>
            <CardDescription>
              Look up decision-makers and verified emails from any company domain and save them to a campaign.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {hunter?.status === "connected" ? (
              <>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  <span>Key: <code>{hunter.secret_hint ?? "saved"}</code></span>
                  {hunter.config.account_label && <span>{hunter.config.account_label}</span>}
                  {typeof hunter.config.credits_remaining === "number" && (
                    <span>{hunter.config.credits_remaining} searches left</span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => onOpenPull("hunter")}>
                    <Search className="h-3.5 w-3.5" /> Domain search &amp; pull
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => onOpenConnect("hunter")}>
                    Update key
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => onDisconnect("hunter", "Hunter.io")} disabled={pending}>
                    <Trash2 className="h-3.5 w-3.5" /> Disconnect
                  </Button>
                </div>
              </>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={() => onOpenConnect("hunter")} disabled={migrationPending}>
                  <Plug className="h-3.5 w-3.5" /> Connect Hunter.io API
                </Button>
                <a
                  href="https://hunter.io/api-keys"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-brand-blue hover:underline"
                >
                  Get API key <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Browser Extension + Clay Direct HTTP API */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between text-base">
              <span className="flex items-center gap-2">
                <Globe className="h-4 w-4 text-brand-blue" /> Browser Lead Clipper (Chrome / Edge / Brave)
              </span>
              <StatusBadge ok={Boolean(tokenPrefix)} yes="Ready" no="Create token below" />
            </CardTitle>
            <CardDescription>
              Save business contacts from web pages you visit directly into LeadCallient. Stores your token safely in
              isolated extension storage (never exposed to host pages).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="clipper-camp" className="text-xs">Default campaign for browser captures</Label>
              <div className="flex gap-2">
                <select
                  id="clipper-camp"
                  className={selectCls}
                  value={clipperCampaign}
                  onChange={(e) => setClipperCampaign(e.target.value)}
                >
                  <option value="">Choose when clipping...</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                {!migrationPending && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={pending}
                    onClick={() => onSaveDefaults("browser_clipper", clipperCampaign, clipperAllowUnphoned)}
                  >
                    Save
                  </Button>
                )}
              </div>
              {!migrationPending && (
                <label className="flex items-center gap-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={clipperAllowUnphoned}
                    onChange={(e) => setClipperAllowUnphoned(e.target.checked)}
                  />
                  Allow saving contacts without a phone number
                </label>
              )}
            </div>

            <div className="space-y-2 rounded-lg border border-line bg-canvas p-3">
              <div className="text-xs font-semibold text-ink">Install Manifest V3 Extension (30 seconds)</div>
              <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
                <li>Download and unzip the extension package below.</li>
                <li>Open <code>chrome://extensions</code> (or <code>edge://extensions</code>) and enable <strong>Developer mode</strong>.</li>
                <li>Click <strong>Load unpacked</strong> and select the unzipped folder.</li>
                <li>Open the extension icon and paste your workspace API token once.</li>
              </ol>
              <Button asChild size="sm" variant="secondary">
                <a href="/api/integrations/extension">
                  <Download className="h-3.5 w-3.5" /> Download Chrome/Edge Extension (.zip)
                </a>
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between text-base">
              <span className="flex items-center gap-2">
                <Webhook className="h-4 w-4 text-brand-blue" /> Clay (Direct HTTP API)
              </span>
              <StatusBadge ok={Boolean(tokenPrefix)} yes="Ready" no="Create token below" />
            </CardTitle>
            <CardDescription>
              Push enriched rows directly from Clay&apos;s HTTP API column (no Zapier needed). Supports single rows or
              batches up to 50 leads; every delivery must include <code>consent: true</code> and <code>consent_text</code>.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="clay-camp" className="text-xs">Default campaign (used if omitted in payload)</Label>
              <div className="flex gap-2">
                <select
                  id="clay-camp"
                  className={selectCls}
                  value={clayCampaign}
                  onChange={(e) => setClayCampaign(e.target.value)}
                >
                  <option value="">Require campaign_id in payload</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                {!migrationPending && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={pending}
                    onClick={() => onSaveDefaults("clay", clayCampaign, clayAllowUnphoned)}
                  >
                    Save
                  </Button>
                )}
              </div>
              {!migrationPending && (
                <label className="flex items-center gap-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={clayAllowUnphoned}
                    onChange={(e) => setClayAllowUnphoned(e.target.checked)}
                  />
                  Allow saving rows without a phone number as contacts
                </label>
              )}
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-xs font-medium text-ink">Clay HTTP API Body (POST)</span>
                <Button size="sm" variant="secondary" onClick={() => copyText(claySample, "Clay JSON")}>
                  <Copy className="h-3.5 w-3.5" /> Copy JSON
                </Button>
              </div>
              <pre className="max-h-44 overflow-auto rounded-md bg-canvas p-2.5 text-[11px] leading-relaxed text-ink">
                {claySample}
              </pre>
            </div>
            <p className="text-[11px] text-muted">
              Method: <code>POST</code> · URL: <code>{endpoint}</code> · Header:{" "}
              <code>Authorization: Bearer &lt;token&gt;</code>. Batch mode: wrap up to 50 rows in{" "}
              <code>{`{ "leads": [...] }`}</code>.
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Workspace Webhook & API Token */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between text-base">
            <span className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-brand-blue" /> Workspace API Token &amp; Webhook (Clay, Extension, Zapier)
            </span>
            <StatusBadge ok={Boolean(tokenPrefix)} yes="Enabled" no="Disabled" />
          </CardTitle>
          <CardDescription>
            One Bearer token authenticates Clay, the Browser Lead Clipper extension, Zapier, Make, and custom forms.
            Per-delivery <code>consent: true</code> and <code>consent_text</code> are always enforced.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-medium text-ink">Endpoint URL (POST)</span>
              <Button size="sm" variant="secondary" onClick={() => copyText(endpoint, "Endpoint URL")}>
                <Copy className="h-3.5 w-3.5" /> Copy
              </Button>
            </div>
            <code className="block break-all rounded-md bg-canvas px-2.5 py-2 text-xs text-ink">{endpoint}</code>
          </div>

          {tokenPrefix && (
            <p className="text-xs text-muted">
              Active token: <code className="tabular">{tokenPrefix}…</code> · last lead received{" "}
              {tokenLastUsedAt ? fmtDateTime(tokenLastUsedAt) : "never"}
            </p>
          )}

          {freshToken && (
            <div className="rounded-md border border-warning/40 bg-warning-tint p-3">
              <p className="mb-1 text-xs font-medium text-warning">Copy this token now — it is shown only once.</p>
              <div className="flex items-center gap-2">
                <code className="tabular flex-1 break-all text-xs text-ink">{freshToken}</code>
                <Button size="sm" variant="secondary" onClick={() => copyText(freshToken, "API token")}>
                  <Copy className="h-3.5 w-3.5" /> Copy
                </Button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={onRotateToken} disabled={pending}>
              {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {tokenPrefix ? "Rotate token" : "Generate token"}
            </Button>
            {tokenPrefix && (
              <Button size="sm" variant="secondary" onClick={onRevokeToken} disabled={pending}>
                Disable token
              </Button>
            )}
          </div>

          {recentEvents.length > 0 && (
            <details className="rounded-md border border-line bg-white">
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-ink">
                Recent API deliveries ({recentEvents.length})
              </summary>
              <div className="overflow-x-auto border-t border-line">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-line bg-canvas text-left text-muted">
                      <th className="px-3 py-1.5 font-medium">When</th>
                      <th className="px-3 py-1.5 font-medium">Source</th>
                      <th className="px-3 py-1.5 font-medium">Campaign</th>
                      <th className="px-3 py-1.5 font-medium">Outcome</th>
                      <th className="px-3 py-1.5 font-medium">Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentEvents.map((ev) => (
                      <tr key={ev.id} className="border-b border-line last:border-0">
                        <td className="px-3 py-1.5 tabular text-muted">{fmtDateTime(ev.received_at)}</td>
                        <td className="px-3 py-1.5 font-medium text-ink">{ev.source ?? "—"}</td>
                        <td className="px-3 py-1.5 text-muted">{ev.campaign_name ?? "—"}</td>
                        <td className="px-3 py-1.5">
                          <Badge variant={ev.outcome === "created" ? "confirm" : "warning"}>{ev.outcome}</Badge>
                        </td>
                        <td className="px-3 py-1.5 text-muted">{ev.error ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
