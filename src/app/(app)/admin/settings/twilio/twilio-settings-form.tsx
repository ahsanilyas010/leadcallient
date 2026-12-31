"use client";

import { useActionState, useState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import {
  disconnectTwilio,
  saveTwilioCredentials,
  setPhoneProvider,
  setTwilioCallerId,
  syncTwilio,
  type TwilioSettingsState,
} from "@/lib/actions/twilio-settings";
import type { PhoneProvider } from "@/lib/calling/provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending}>
      {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save and verify"}
    </Button>
  );
}

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  function run(fn: () => Promise<TwilioSettingsState | null>) {
    start(async () => {
      try {
        const res = await fn();
        if (!res) return;
        if (res.error) toast.error(res.error);
        else toast.success(res.message ?? "Done.");
        router.refresh();
      } catch {
        toast.error("Something went wrong. Try again.");
      }
    });
  }
  return { pending, run };
}

export function TwilioSettingsForm({ accountSid }: { accountSid?: string }) {
  const [state, action] = useActionState<TwilioSettingsState, FormData>(saveTwilioCredentials, {});
  return (
    <form action={action} className="flex flex-col gap-4" autoComplete="off">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="account_sid">Account SID</Label>
        <Input id="account_sid" name="account_sid" required defaultValue={accountSid} readOnly={Boolean(accountSid)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="auth_token">Auth Token</Label>
        <Input id="auth_token" name="auth_token" type="password" required autoComplete="new-password" />
        <p className="text-xs text-muted">Stored encrypted. It is never sent back to the browser after saving.</p>
      </div>
      {state.error && (
        <p className="text-sm text-danger" role="alert">
          {state.error}
        </p>
      )}
      {state.ok && <p className="text-sm text-brand-green-text">{state.message ?? "Connected."}</p>}
      <div>
        <SubmitButton />
      </div>
    </form>
  );
}

export function TwilioActions() {
  const { pending, run } = useRun();

  async function disconnect(): Promise<TwilioSettingsState | null> {
    const res = await disconnectTwilio();
    if (!res.recordingsAtRisk) return res;
    const n = res.recordingsAtRisk;
    const ok = window.confirm(
      `${n} recording${n === 1 ? " is" : "s are"} still at Twilio and not copied here yet. If you disconnect now, ${n === 1 ? "it" : "they"} can't be played in LeadCallient. Open ${n === 1 ? "it" : "them"} on the Quality screen first to copy ${n === 1 ? "it" : "them"}. Disconnect anyway?`,
    );
    return ok ? disconnectTwilio(true) : null;
  }

  return (
    <div className="flex gap-2">
      <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => run(syncTwilio)}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verify and sync numbers"}
      </Button>
      <Button
        type="button"
        variant="danger"
        size="sm"
        disabled={pending}
        onClick={() => {
          if (window.confirm("Disconnect Twilio? Your team goes back to calling through Zoom Phone.")) run(disconnect);
        }}
      >
        Disconnect
      </Button>
    </div>
  );
}

export function CallerIdForm({ numbers, current }: { numbers: { value: string; label: string }[]; current: string }) {
  const [value, setValue] = useState(current);
  const { pending, run } = useRun();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="caller_id">Number</Label>
        <select
          id="caller_id"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="h-9 rounded-md border border-line bg-white px-3 text-sm text-ink"
        >
          {!numbers.some((n) => n.value === value) && <option value={value}>Choose a number</option>}
          {numbers.map((n) => (
            <option key={n.value} value={n.value}>
              {n.label}
            </option>
          ))}
        </select>
      </div>
      <Button type="button" variant="secondary" disabled={pending || !value || value === current} onClick={() => run(() => setTwilioCallerId(value))}>
        Save caller ID
      </Button>
    </div>
  );
}

export function ProviderForm({ current, canUseTwilio }: { current: PhoneProvider; canUseTwilio: boolean }) {
  const [value, setValue] = useState<PhoneProvider>(current);
  const { pending, run } = useRun();
  const options: { id: PhoneProvider; label: string; note: string; disabled?: boolean }[] = [
    { id: "zoom", label: "Zoom Phone", note: "Calls run in the Zoom panel. Each agent needs a Zoom Phone licence." },
    {
      id: "twilio",
      label: "Twilio",
      note: canUseTwilio ? "Calls run in the browser through your Twilio account." : "Finish steps 1 and 2 first.",
      disabled: !canUseTwilio && current !== "twilio",
    },
  ];
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-2" disabled={pending}>
        <legend className="sr-only">Phone system</legend>
        {options.map((o) => (
          <label key={o.id} className={`flex items-start gap-3 rounded-lg border border-line px-4 py-3 text-sm ${o.disabled ? "opacity-60" : "cursor-pointer"}`}>
            <input type="radio" name="phone_provider" value={o.id} checked={value === o.id} disabled={o.disabled} onChange={() => setValue(o.id)} className="mt-1" />
            <span>
              <span className="font-medium text-ink">
                {o.label}
                {current === o.id ? " (in use)" : ""}
              </span>
              <span className="block text-muted">{o.note}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div>
        <Button type="button" disabled={pending || value === current} onClick={() => run(() => setPhoneProvider(value))}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save phone system"}
        </Button>
      </div>
    </div>
  );
}
