// Pure call-lifecycle state machine for Twilio (tested in call-events.test.ts).
//
// One call has two legs. The AGENT leg rings the browser; the LEAD leg is the
// real phone call. Only the lead's leg decides what happened: ringing, answered,
// how long. The agent's leg only closes the call when the lead's never started.
//
// Twilio's callbacks can arrive late, twice or out of order, so status only
// moves forward. The one correction allowed: if the agent's leg closed the call
// before any news of the lead's, the lead's own final result replaces it.
import { clampDuration, isTerminal, type CallStatus } from "@/lib/zoom-phone/call-state";

export interface TwilioCallRow {
  status: CallStatus;
  provider_call_sid: string | null;
  lead_call_sid: string | null;
  answered_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
}

export type TwilioCallPatch = Partial<TwilioCallRow>;
export type TwilioTransition = { ok: true; patch: TwilioCallPatch } | { ok: false; reason: string };

export interface LegEvent {
  callSid: string;
  callStatus: string;
  durationSeconds?: number | null;
}

const FINAL: Record<string, CallStatus> = {
  completed: "completed",
  busy: "busy",
  "no-answer": "no-answer",
  failed: "failed",
  canceled: "canceled",
};

export function applyLeadEvent(row: TwilioCallRow, ev: LegEvent, now: Date = new Date()): TwilioTransition {
  if (row.lead_call_sid && row.lead_call_sid !== ev.callSid) return { ok: false, reason: "event belongs to a different call" };
  const iso = now.toISOString();
  const closed = isTerminal(row.status);
  const final = FINAL[ev.callStatus];

  if (final) {
    if (closed && row.lead_call_sid) {
      // Seen before. Only fill in a duration that was missing.
      const d = clampDuration(ev.durationSeconds ?? null);
      return { ok: true, patch: row.status === "completed" && final === "completed" && row.duration_seconds === null && d !== null ? { duration_seconds: d } : {} };
    }
    const patch: TwilioCallPatch = { lead_call_sid: ev.callSid, status: final, ended_at: row.ended_at ?? iso };
    if (final === "completed") {
      const duration = clampDuration(ev.durationSeconds ?? null);
      if (duration !== null) patch.duration_seconds = duration;
      // The answered callback was missed or is still on its way.
      if (!row.answered_at) patch.answered_at = new Date(now.getTime() - (duration ?? 0) * 1000).toISOString();
    }
    return { ok: true, patch };
  }

  if (closed) return { ok: false, reason: `call already ${row.status}` };
  const bind: TwilioCallPatch = row.lead_call_sid ? {} : { lead_call_sid: ev.callSid };
  switch (ev.callStatus) {
    case "queued":
    case "initiated":
      return { ok: true, patch: bind };
    case "ringing":
      return { ok: true, patch: row.status === "initiated" ? { ...bind, status: "ringing" } : bind };
    case "in-progress":
    case "answered":
      return { ok: true, patch: row.status === "in-progress" ? bind : { ...bind, status: "in-progress", answered_at: row.answered_at ?? iso } };
    default:
      return { ok: false, reason: "unknown call status" };
  }
}

export function applyAgentEvent(row: TwilioCallRow, ev: LegEvent, now: Date = new Date()): TwilioTransition {
  if (row.provider_call_sid && row.provider_call_sid !== ev.callSid) return { ok: false, reason: "event belongs to a different call" };
  const bind: TwilioCallPatch = row.provider_call_sid ? {} : { provider_call_sid: ev.callSid };
  const final = FINAL[ev.callStatus];
  if (!final || isTerminal(row.status) || row.lead_call_sid) return { ok: true, patch: bind };
  // The lead was never dialled: hung up first (canceled), or the browser
  // didn't pick up (failed).
  const status: CallStatus = final === "completed" || final === "canceled" ? "canceled" : "failed";
  return { ok: true, patch: { ...bind, status, ended_at: row.ended_at ?? now.toISOString() } };
}
