"use client";

import { GripVertical, Mail, Globe, Clock, PhoneCall, CalendarClock } from "lucide-react";
import { useDraggable } from "@dnd-kit/core";
import { Badge } from "@/components/ui/badge";
import { DialButton } from "@/components/phone/dial-button";
import { fmtDateTime } from "@/lib/format";
import { STAGES } from "@/lib/pipeline/filters";
import type { PipelineCard } from "@/lib/pipeline/load";

function title(c: PipelineCard): string {
  return c.company_name || c.contact_name || "Unnamed lead";
}

export function CardBody({ card, tz, readOnly }: { card: PipelineCard; tz: string; readOnly: boolean }) {
  const overdue =
    card.display_stage === "appointment_overdue" ||
    (card.callback_due_at !== null && new Date(card.callback_due_at).getTime() <= Date.now());
  const callbackRequested = card.stage === "callback";
  const upcoming = card.display_stage === "appointment_set";
  return (
    <div className="space-y-1.5 text-xs" data-testid="pipeline-card" data-stage={card.display_stage}>
      <div className="flex flex-wrap gap-1">
        {overdue && <Badge variant="danger">Overdue</Badge>}
        {upcoming && <Badge variant="blue">Upcoming</Badge>}
        {callbackRequested && <Badge variant="warning">Callback requested</Badge>}
        {card.suppressed && <Badge variant="danger">Do not call</Badge>}
      </div>
      <div>
        <p className="text-sm font-medium text-ink">{title(card)}</p>
        {card.company_name && card.contact_name && <p className="text-muted">{card.contact_name}</p>}
      </div>
      {readOnly ? (
        <p className="tabular text-ink">{card.phone_e164}</p>
      ) : (
        <DialButton leadId={card.id} phone={card.phone_e164} blockedReason={card.dial_block_reason} />
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-muted">
        {card.email && (
          <a href={`mailto:${card.email}`} className="inline-flex items-center gap-1 hover:text-ink hover:underline">
            <Mail className="size-3" aria-hidden /> {card.email}
          </a>
        )}
        {card.website && (
          <a
            href={/^https?:\/\//i.test(card.website) ? card.website : `https://${card.website}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 hover:text-ink hover:underline"
          >
            <Globe className="size-3" aria-hidden /> {card.website}
          </a>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-muted">
        <div className="col-span-2">
          Stage: <span className="text-ink">{STAGES.find((s) => s.id === card.display_stage)?.label}</span>
          {card.last_outcome_label && <> · {card.last_outcome_label}</>}
        </div>
        <div className="inline-flex items-center gap-1">
          <Clock className="size-3" aria-hidden />
          {card.days_since_contact === null ? "Never contacted" : card.days_since_contact === 0 ? "Contacted today" : `${card.days_since_contact}d since contact`}
        </div>
        <div className="inline-flex items-center gap-1">
          <PhoneCall className="size-3" aria-hidden /> {card.attempts} of {card.max_attempts}
        </div>
        {card.next_action_at && (
          <div className="col-span-2 inline-flex items-center gap-1">
            <CalendarClock className="size-3" aria-hidden />
            {card.next_action === "callback" ? "Callback" : "Appointment"} {fmtDateTime(card.next_action_at, tz)}
          </div>
        )}
        <div className="col-span-2">{card.assigned_name ? `Agent: ${card.assigned_name}` : "Unassigned"}</div>
      </dl>
      {card.dial_block_reason && !readOnly && <p className="text-danger">{card.dial_block_reason}</p>}
    </div>
  );
}

export function DraggableCard({
  card,
  tz,
  readOnly,
  moveSelect,
}: {
  card: PipelineCard;
  tz: string;
  readOnly: boolean;
  // A keyboard- and phone-friendly alternative to dragging.
  moveSelect: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: card.id, data: { card }, disabled: readOnly });
  return (
    <article ref={setNodeRef} className={`rounded-xl border border-line bg-white p-3 shadow-sm ${isDragging ? "opacity-40" : ""}`}>
      <div className="mb-1 flex items-start gap-1">
        {!readOnly && (
          <button
            type="button"
            className="-ml-1 mt-0.5 cursor-grab touch-none rounded p-0.5 text-muted hover:bg-canvas hover:text-ink active:cursor-grabbing"
            aria-label={`Drag ${title(card)} to another stage`}
            {...attributes}
            {...listeners}
          >
            <GripVertical className="size-4" aria-hidden />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <CardBody card={card} tz={tz} readOnly={readOnly} />
        </div>
      </div>
      {!readOnly && moveSelect}
    </article>
  );
}
