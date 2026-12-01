// Pure rules for role-scoped Zoom Phone connections. No Next/Supabase imports,
// so scripts/leadgen-caller-proof.ts can exercise exactly what the app uses.

export interface ConnectionLike {
  enabled: boolean;
  caller_ids: string[];
  default_caller_id: string | null;
}

export interface HealthCounts {
  agents_total: number;
  agents_ready: number;
  agents_sign_in: number;
  agents_unavailable: number;
}

export type ConnectionHealth =
  | "disabled"
  | "no-caller-ids"
  | "no-agents"
  | "connected"
  | "sign-in-expired"
  | "smart-embed-missing"
  | "waiting";

// What an admin sees for one connection. "connected" means at least one
// person on it has a ready dial pad right now (reports older than 10 minutes
// are ignored by the database function that produces the counts).
export function healthOf(c: ConnectionLike, h: HealthCounts | undefined): ConnectionHealth {
  if (!c.enabled) return "disabled";
  if (c.caller_ids.length === 0) return "no-caller-ids";
  if (!h || h.agents_total === 0) return "no-agents";
  if (h.agents_ready > 0) return "connected";
  if (h.agents_sign_in > 0) return "sign-in-expired";
  if (h.agents_unavailable > 0) return "smart-embed-missing";
  return "waiting";
}

export const HEALTH_LABEL: Record<ConnectionHealth, { label: string; hint: string; tone: "good" | "warn" | "bad" | "idle" }> = {
  disabled: { label: "Turned off", hint: "Nobody can dial on this line until it is turned on.", tone: "idle" },
  "no-caller-ids": { label: "No caller ID", hint: "Add at least one caller ID (a Zoom Phone number) for this line.", tone: "bad" },
  "no-agents": { label: "No one assigned", hint: "No active people with this role are on this line yet.", tone: "idle" },
  connected: { label: "Connected", hint: "At least one person's dial pad is signed in and ready.", tone: "good" },
  "sign-in-expired": { label: "Sign-in expired", hint: "Dial pads are asking for a Zoom sign-in. Ask the caller to sign in again in the dial pad.", tone: "warn" },
  "smart-embed-missing": {
    label: "Smart Embed not installed",
    hint: "The dial pad never loaded. The Zoom admin needs a Zoom Phone licence and the Zoom Phone Smart Embed app installed.",
    tone: "bad",
  },
  waiting: { label: "Waiting for a caller", hint: "No dial pad has reported in the last 10 minutes.", tone: "idle" },
};

// The caller ID for a call. A campaign can override the line's default, but
// only with a number that really belongs to the line (otherwise Zoom would
// refuse it), so a stray campaign number never leaves the connection.
export function pickCallerId(campaignCallerId: string | null | undefined, conn: Pick<ConnectionLike, "caller_ids" | "default_caller_id">): string | null {
  if (campaignCallerId && conn.caller_ids.includes(campaignCallerId)) return campaignCallerId;
  return conn.default_caller_id ?? conn.caller_ids[0] ?? null;
}
