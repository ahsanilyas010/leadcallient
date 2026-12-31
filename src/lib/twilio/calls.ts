import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import type { CallStatus } from "@/lib/zoom-phone/call-state";
import type { TwilioCallRow, TwilioTransition } from "./call-events";

export type TwilioCall = TwilioCallRow & {
  id: string;
  workspace_id: string;
  campaign_id: string | null;
  from_number: string | null;
  to_number: string | null;
  recording_sid: string | null;
  recording_path: string | null;
};

const SELECT =
  "id, workspace_id, campaign_id, from_number, to_number, recording_sid, recording_path, status, provider_call_sid, lead_call_sid, answered_at, ended_at, duration_seconds";

// Service role, so callers must have checked who is asking (a signed webhook,
// or a signed-in agent who owns the call).
export async function loadTwilioCall(callId: string): Promise<TwilioCall | null> {
  const { data } = await createServiceClient().from("calls").select(SELECT).eq("id", callId).eq("provider", "twilio").maybeSingle();
  return data ? { ...data, status: data.status as CallStatus } : null;
}

// Reads the call, works out the change, and writes it only if the call hasn't
// moved meanwhile; otherwise looks again. Callbacks for one call often overlap.
export async function applyToCall(callId: string, decide: (row: TwilioCall) => TwilioTransition): Promise<{ ok: boolean }> {
  const admin = createServiceClient();
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await loadTwilioCall(callId);
    if (!row) return { ok: false };
    const t = decide(row);
    if (!t.ok || Object.keys(t.patch).length === 0) return { ok: true };
    let q = admin.from("calls").update(t.patch).eq("id", callId).eq("status", row.status);
    q = row.lead_call_sid ? q.eq("lead_call_sid", row.lead_call_sid) : q.is("lead_call_sid", null);
    q = row.provider_call_sid ? q.eq("provider_call_sid", row.provider_call_sid) : q.is("provider_call_sid", null);
    const { data, error } = await q.select("id");
    if (error) return { ok: false };
    if (data && data.length > 0) return { ok: true };
  }
  return { ok: false };
}
