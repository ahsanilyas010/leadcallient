"use client";

import { useActionState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { deleteConnection, saveConnection, type PhoneConnectionState } from "@/lib/actions/zoom-phone-connections";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { RealTables } from "@/lib/supabase/real-types";

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending}>
      {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : label}
    </Button>
  );
}

const SELECT =
  "h-9 w-full rounded-md border border-line bg-white px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand-blue/40";

export function PhoneLineForm({
  line,
  teams,
  campaigns,
}: {
  line?: RealTables<"zoom_phone_connections">;
  teams: { id: string; name: string }[];
  campaigns: { id: string; name: string }[];
}) {
  const [state, action] = useActionState<PhoneConnectionState, FormData>(saveConnection, {});
  const idp = line?.id ?? "new";
  return (
    <form action={action} className="flex flex-col gap-4" autoComplete="off">
      {line && <input type="hidden" name="id" value={line.id} />}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`name-${idp}`}>Line name</Label>
        <Input id={`name-${idp}`} name="name" required maxLength={80} defaultValue={line?.name ?? ""} placeholder="Lead gen London" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`team-${idp}`}>Only for team (optional)</Label>
          <select id={`team-${idp}`} name="team_id" className={SELECT} defaultValue={line?.team_id ?? ""}>
            <option value="">Whole role</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`camp-${idp}`}>Only for campaign (optional)</Label>
          <select id={`camp-${idp}`} name="campaign_id" className={SELECT} defaultValue={line?.campaign_id ?? ""}>
            <option value="">All campaigns</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`acct-${idp}`}>Zoom account (a label for your team, optional)</Label>
        <Input id={`acct-${idp}`} name="zoom_account_label" maxLength={120} defaultValue={line?.zoom_account_label ?? ""} placeholder="acme.zoom.us" />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`ids-${idp}`}>Caller IDs</Label>
        <Textarea
          id={`ids-${idp}`}
          name="caller_ids"
          rows={3}
          defaultValue={line?.caller_ids.join("\n") ?? ""}
          placeholder={"+44 20 7183 8750\n+44 20 7183 8751"}
        />
        <p className="text-xs text-muted">Zoom Phone numbers callers show to the person they ring, one per line, with the country code.</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`def-${idp}`}>Default caller ID (optional)</Label>
        <Input id={`def-${idp}`} name="default_caller_id" defaultValue={line?.default_caller_id ?? ""} placeholder="First one is used if left empty" />
        <p className="text-xs text-muted">A campaign&apos;s own caller ID is used instead when it is one of the numbers above.</p>
      </div>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" name="enabled" defaultChecked={line?.enabled ?? true} />
        Line is on
      </label>
      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      {state.ok && <p className="text-sm text-brand-green-text">{state.message ?? "Saved."}</p>}
      <div>
        <Submit label={line ? "Save line" : "Add phone line"} />
      </div>
    </form>
  );
}

export function DeleteLineButton({ id }: { id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="ghost"
      disabled={pending}
      onClick={() => {
        if (!window.confirm("Delete this phone line? Callers on it won't be able to dial until another line applies.")) return;
        start(async () => {
          const res = await deleteConnection(id);
          if (res.error) toast.error(res.error);
          else {
            toast.success("Phone line deleted.");
            router.refresh();
          }
        });
      }}
    >
      Delete line
    </Button>
  );
}
