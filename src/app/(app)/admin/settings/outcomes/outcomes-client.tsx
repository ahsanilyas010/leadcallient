"use client";

import { useActionState, useState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { deleteOutcome, saveOutcome, setBuiltInOutcome, type OutcomeState } from "@/lib/actions/dispositions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SETTABLE_STAGES, STAGE_LABEL } from "@/lib/pipeline/filters";
import type { RealTables } from "@/lib/supabase/real-types";

const SELECT = "h-9 w-full rounded-md border border-line bg-white px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand-blue/40";

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending}>
      {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : label}
    </Button>
  );
}

export function OutcomeForm({ outcome, templates }: { outcome?: RealTables<"dispositions">; templates: { id: string; name: string }[] }) {
  const [state, action] = useActionState<OutcomeState, FormData>(saveOutcome, {});
  const k = outcome?.id ?? "new";
  const check = (name: string, label: string, checked: boolean) => (
    <label className="flex items-center gap-2 text-sm text-ink">
      <input type="checkbox" name={name} defaultChecked={checked} /> {label}
    </label>
  );
  return (
    <form action={action} className="flex flex-col gap-4" autoComplete="off">
      {outcome && <input type="hidden" name="id" value={outcome.id} />}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`o-label-${k}`}>Name</Label>
        <Input id={`o-label-${k}`} name="label" required maxLength={60} defaultValue={outcome?.label ?? ""} placeholder="Booked a site visit" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`o-stage-${k}`}>Moves the lead to</Label>
          <select id={`o-stage-${k}`} name="target_stage" className={SELECT} defaultValue={outcome?.target_stage ?? ""}>
            <option value="">Stays where it is (New becomes Contacted)</option>
            {SETTABLE_STAGES.map((s) => (
              <option key={s} value={s}>
                {STAGE_LABEL[s]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`o-group-${k}`}>Counts in reports as</Label>
          <select id={`o-group-${k}`} name="outcome_group" className={SELECT} defaultValue={outcome?.outcome_group ?? "connect"}>
            <option value="connect">A connect (spoke to someone)</option>
            <option value="no_connect">Not a connect</option>
            <option value="conversion">A conversion</option>
            <option value="dnc">Do not call</option>
          </select>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`o-tpl-${k}`}>Send an email (optional)</Label>
        <select id={`o-tpl-${k}`} name="email_template_id" className={SELECT} defaultValue={outcome?.email_template_id ?? ""}>
          <option value="">No email</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted">Only approved templates. Unsubscribes are respected and every send is logged.</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {check("requires_datetime", "Needs a date and time", outcome?.requires_datetime ?? false)}
        {check("requires_note", "Needs a note", outcome?.requires_note ?? false)}
        {check("counts_as_attempt", "Uses up one attempt", outcome?.counts_as_attempt ?? true)}
        {check("sets_dnc", "Adds the number to the do-not-call list", outcome?.sets_dnc ?? false)}
        {check("is_active", "On (shown to callers)", outcome?.is_active ?? true)}
      </div>
      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      {state.ok && <p className="text-sm text-brand-green-text">{state.message}</p>}
      <div>
        <Submit label={outcome ? "Save outcome" : "Add outcome"} />
      </div>
    </form>
  );
}

export function DeleteOutcomeButton({ id }: { id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="ghost"
      disabled={pending}
      onClick={() => {
        if (!window.confirm("Delete this outcome?")) return;
        start(async () => {
          const res = await deleteOutcome(id);
          if (res.error) toast.error(res.error);
          else {
            toast.success("Outcome deleted.");
            router.refresh();
          }
        });
      }}
    >
      Delete outcome
    </Button>
  );
}

export function BuiltInRow({
  id,
  label,
  defaultStage,
  hidden,
  stageOverride,
}: {
  id: string;
  label: string;
  defaultStage: string | null;
  hidden: boolean;
  stageOverride: string | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [isHidden, setHidden] = useState(hidden);
  const [stage, setStage] = useState(stageOverride ?? "");

  function save(nextHidden: boolean, nextStage: string) {
    start(async () => {
      const res = await setBuiltInOutcome(id, nextHidden, nextStage || null);
      if (res.error) toast.error(res.error);
      else router.refresh();
    });
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm" data-testid="builtin-outcome">
      <span className={isHidden ? "text-muted line-through" : "text-ink"}>{label}</span>
      <span className="flex items-center gap-2">
        <label className="sr-only" htmlFor={`bs-${id}`}>
          Stage for {label}
        </label>
        <select
          id={`bs-${id}`}
          className="h-8 rounded-md border border-line bg-white px-2 text-xs"
          value={stage}
          disabled={pending}
          onChange={(e) => {
            setStage(e.target.value);
            save(isHidden, e.target.value);
          }}
        >
          <option value="">{defaultStage ? `${STAGE_LABEL[defaultStage]} (default)` : "Stays in stage (default)"}</option>
          {SETTABLE_STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABEL[s]}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-xs text-muted">
          <input
            type="checkbox"
            checked={isHidden}
            disabled={pending}
            onChange={(e) => {
              setHidden(e.target.checked);
              save(e.target.checked, stage);
            }}
          />
          Hide
        </label>
      </span>
    </li>
  );
}
