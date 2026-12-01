import { DialButton } from "@/components/phone/dial-button";
import { Badge } from "@/components/ui/badge";
import { TableWrap } from "@/components/ui/data-table";
import { EMPTY, fmtDateTime } from "@/lib/format";
import { STAGE_LABEL } from "@/lib/pipeline/filters";
import type { PipelineCard } from "@/lib/pipeline/load";

export function PipelineTable({ cards, tz, readOnly }: { cards: PipelineCard[]; tz: string; readOnly: boolean }) {
  return (
    <TableWrap label="Pipeline leads">
      <table className="w-full min-w-[56rem] text-left text-sm" data-testid="pipeline-table">
        <thead className="border-b border-line text-xs text-muted">
          <tr>
            <th className="px-3 py-2 font-medium">Company / contact</th>
            <th className="px-3 py-2 font-medium">Phone</th>
            <th className="px-3 py-2 font-medium">Stage</th>
            <th className="px-3 py-2 font-medium">Last outcome</th>
            <th className="px-3 py-2 font-medium">Last contact</th>
            <th className="px-3 py-2 font-medium">Next action</th>
            <th className="px-3 py-2 font-medium">Attempts</th>
            <th className="px-3 py-2 font-medium">Agent</th>
          </tr>
        </thead>
        <tbody>
          {cards.length === 0 && (
            <tr>
              <td colSpan={8} className="px-3 py-8 text-center text-muted">
                No leads match these filters.
              </td>
            </tr>
          )}
          {cards.map((c) => (
            <tr key={c.id} className="border-b border-line bg-surface last:border-0" data-testid="pipeline-row">
              <td className="px-3 py-2">
                <div className="font-medium text-ink">{c.company_name ?? c.contact_name ?? EMPTY}</div>
                {c.company_name && c.contact_name && <div className="text-xs text-muted">{c.contact_name}</div>}
              </td>
              <td className="px-3 py-2">{readOnly ? <span className="tabular">{c.phone_e164 ?? EMPTY}</span> : <DialButton leadId={c.id} phone={c.phone_e164} blockedReason={c.dial_block_reason} />}</td>
              <td className="px-3 py-2">
                <Badge variant={c.display_stage === "appointment_overdue" ? "danger" : c.display_stage === "won" ? "confirm" : "neutral"}>{STAGE_LABEL[c.display_stage]}</Badge>
              </td>
              <td className="px-3 py-2 text-muted">{c.last_outcome_label ?? EMPTY}</td>
              <td className="px-3 py-2 text-muted">{c.days_since_contact === null ? "Never" : `${c.days_since_contact}d ago`}</td>
              <td className="px-3 py-2 text-muted">{c.next_action_at ? `${c.next_action === "callback" ? "Callback" : "Appt"} ${fmtDateTime(c.next_action_at, tz)}` : EMPTY}</td>
              <td className="tabular px-3 py-2 text-muted">
                {c.attempts} of {c.max_attempts}
              </td>
              <td className="px-3 py-2 text-muted">{c.assigned_name ?? "Unassigned"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}
