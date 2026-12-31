"use client";

import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import {
  activateWhatsappNumber,
  connectWhatsapp,
  disconnectWhatsapp,
  refreshWhatsapp,
  saveWhatsappNumber,
  type WhatsappSettingsState,
} from "@/lib/actions/whatsapp-settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function ConnectForm() {
  const [state, action, pending] = useActionState<WhatsappSettingsState, FormData>(connectWhatsapp, {});
  return (
    <form action={action} className="flex flex-col gap-4" autoComplete="off">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="waba_id">WhatsApp Business Account ID</Label>
        <Input id="waba_id" name="waba_id" inputMode="numeric" required />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="access_token">Permanent access token</Label>
        <Input id="access_token" name="access_token" type="password" required autoComplete="new-password" />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="app_secret">App secret</Label>
        <Input id="app_secret" name="app_secret" type="password" required autoComplete="new-password" />
        <p className="text-xs text-muted">Both are stored encrypted and never shown again.</p>
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      )}
      {state.ok && <p className="text-sm text-brand-green-text">{state.message}</p>}
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Connecting" /> : "Connect"}
        </Button>
      </div>
    </form>
  );
}

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<WhatsappSettingsState>) =>
    start(async () => {
      const res = await fn().catch((): WhatsappSettingsState => ({ error: "The connection dropped. Try again." }));
      if (res.error) toast.error(res.error);
      else toast.success(res.message ?? "Done.");
      router.refresh();
    });
  return { pending, run };
}

export function ConnectionActions({ connectionId, connected }: { connectionId: string; connected: boolean }) {
  const { pending, run } = useRun();
  if (!connected) return <p className="text-sm text-muted">To use these numbers again, enter this account&rsquo;s keys below.</p>;
  return (
    <div className="flex gap-2">
      <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => run(() => refreshWhatsapp(connectionId))}>
        Refresh numbers
      </Button>
      <Button
        type="button"
        variant="danger"
        size="sm"
        disabled={pending}
        onClick={() => {
          if (window.confirm("Disconnect this account? Its numbers stop receiving and sending here. Past chats are kept.")) run(() => disconnectWhatsapp(connectionId));
        }}
      >
        Disconnect
      </Button>
    </div>
  );
}

function Choices({
  legend,
  options,
  chosen,
  onChange,
  empty,
}: {
  legend: string;
  options: { id: string; name: string }[];
  chosen: string[];
  onChange: (ids: string[]) => void;
  empty: string;
}) {
  return (
    <fieldset className="min-w-0 flex-1">
      <legend className="text-sm font-medium text-ink">{legend}</legend>
      <div className="mt-1 max-h-44 space-y-1 overflow-y-auto rounded-md border border-line p-2">
        {options.length === 0 && <p className="text-xs text-muted">{empty}</p>}
        {options.map((o) => (
          <label key={o.id} className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={chosen.includes(o.id)}
              onChange={(e) => onChange(e.target.checked ? [...chosen, o.id] : chosen.filter((x) => x !== o.id))}
            />
            <span className="truncate">{o.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function NumberCard({
  number,
  connected,
  campaigns,
  agents,
  campaignIds,
  userIds,
}: {
  number: { id: string; label: string; displayPhone: string; verifiedName: string | null; quality: string | null; isActive: boolean };
  connected: boolean;
  campaigns: { id: string; name: string }[];
  agents: { id: string; name: string }[];
  campaignIds: string[];
  userIds: string[];
}) {
  const { pending, run } = useRun();
  const [label, setLabel] = useState(number.label);
  const [isActive, setActive] = useState(number.isActive);
  const [camps, setCamps] = useState(campaignIds);
  const [users, setUsers] = useState(userIds);
  const [pin, setPin] = useState("");
  const unassigned = campaignIds.length === 0 && userIds.length === 0;

  return (
    <details className="rounded-xl border border-line px-4 py-3">
      <summary className="disclosure text-sm text-ink">
        <span className="font-medium">{number.label}</span> <span className="text-muted">{number.displayPhone}</span>{" "}
        {!number.isActive ? <Badge>Off</Badge> : unassigned ? <Badge variant="warning">Managers only</Badge> : null}{" "}
        {number.quality === "RED" && <Badge variant="danger">Low quality rating</Badge>}
      </summary>
      <div className="mt-4 space-y-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`label-${number.id}`}>Name in LeadCallient</Label>
          <Input id={`label-${number.id}`} value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
          {number.verifiedName && <p className="text-xs text-muted">Customers see: {number.verifiedName}</p>}
        </div>
        <div className="flex flex-col gap-4 sm:flex-row">
          <Choices legend="Campaigns" options={campaigns} chosen={camps} onChange={setCamps} empty="No campaigns yet." />
          <Choices legend="Agents" options={agents} chosen={users} onChange={setUsers} empty="No agents yet." />
        </div>
        <p className="text-xs text-muted">Everyone on a ticked campaign, and every ticked agent, can read and answer this number&rsquo;s chats.</p>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={isActive} onChange={(e) => setActive(e.target.checked)} /> Agents can use this number
        </label>
        <Button
          type="button"
          size="sm"
          disabled={pending}
          onClick={() => run(() => saveWhatsappNumber({ id: number.id, label, isActive, campaignIds: camps, userIds: users }))}
        >
          {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Saving" /> : "Save"}
        </Button>
        {connected && (
          <div className="border-t border-line pt-3">
            <Label htmlFor={`pin-${number.id}`}>New number? Activate it with a 6-digit PIN you choose</Label>
            <div className="mt-1.5 flex gap-2">
              <Input
                id={`pin-${number.id}`}
                className="w-32"
                inputMode="numeric"
                maxLength={6}
                autoComplete="off"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
              />
              <Button type="button" size="sm" variant="secondary" disabled={pending || pin.length !== 6} onClick={() => run(() => activateWhatsappNumber(number.id, pin))}>
                Activate
              </Button>
            </div>
            <p className="mt-1 text-xs text-muted">If the number already has a two-step PIN, enter that one.</p>
          </div>
        )}
      </div>
    </details>
  );
}
