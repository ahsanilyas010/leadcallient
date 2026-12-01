"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { moveLeadStage } from "@/lib/actions/pipeline";
import { STAGE_LABEL, type SettableStage } from "@/lib/pipeline/filters";
import type { PipelineCard } from "@/lib/pipeline/load";

export interface MoveDisposition {
  code: string;
  label: string;
  target_stage: string | null;
  requires_note: boolean;
}

const SELECT = "h-9 w-full rounded-md border border-line bg-white px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand-blue/40";

// "Move to <stage>". Won and Lost need an outcome; Callback and Appointment
// need a date and time. The database checks all of this again.
export function MoveDialog({
  card,
  stage,
  dispositions,
  onClose,
  onMoved,
}: {
  card: PipelineCard;
  stage: SettableStage;
  dispositions: MoveDisposition[];
  onClose: () => void;
  onMoved: () => void;
}) {
  const needsOutcome = stage === "won" || stage === "lost";
  const needsDate = stage === "callback" || stage === "appointment_set";
  const options = dispositions.filter((d) => d.target_stage === stage);
  const [code, setCode] = useState(options[0]?.code ?? "");
  const [note, setNote] = useState("");
  const [due, setDue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const chosen = options.find((d) => d.code === code);

  function submit() {
    setError(null);
    if (needsOutcome && !code) return setError("Pick an outcome to move a lead to this stage.");
    if (needsDate && !due) return setError("Pick a date and time.");
    if (chosen?.requires_note && !note.trim()) return setError("This outcome needs a note.");
    start(async () => {
      const res = await moveLeadStage({
        leadId: card.id,
        stage,
        dispositionCode: code || undefined,
        note: note.trim() || undefined,
        dueAt: due ? new Date(due).toISOString() : undefined,
      });
      if (res.error) setError(res.error);
      else {
        toast.success(`Moved to ${STAGE_LABEL[stage]}.`);
        onMoved();
      }
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move to {STAGE_LABEL[stage]}</DialogTitle>
          <DialogDescription>{card.company_name || card.contact_name || "This lead"} is currently in {STAGE_LABEL[card.display_stage]}.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {(needsOutcome || options.length > 0) && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mv-outcome">Outcome{needsOutcome ? "" : " (optional)"}</Label>
              <select id="mv-outcome" className={SELECT} value={code} onChange={(e) => setCode(e.target.value)}>
                {!needsOutcome && <option value="">No outcome</option>}
                {options.map((d) => (
                  <option key={d.code} value={d.code}>
                    {d.label}
                  </option>
                ))}
              </select>
              {needsOutcome && options.length === 0 && <p className="text-xs text-danger">No outcome is set up for this stage. An admin can add one in Settings &gt; Outcomes.</p>}
            </div>
          )}
          {needsDate && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mv-due">{stage === "callback" ? "Call back at" : "Appointment at"}</Label>
              <Input id="mv-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mv-note">Note{chosen?.requires_note ? "" : " (optional)"}</Label>
            <Textarea id="mv-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={pending || (needsOutcome && options.length === 0)}>
            Move lead
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
