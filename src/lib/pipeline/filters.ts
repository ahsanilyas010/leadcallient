// Pipeline stages and filters. Pure (no Next/Supabase imports) so the exact
// logic the page uses is unit-tested. The database function pipeline_leads()
// (migration 128) is what actually applies a filter; this file only describes
// the filter and converts it to and from a URL.

export const STAGES = [
  { id: "new", label: "New", hint: "Loaded, screened, not yet called", computed: false },
  { id: "contacted", label: "Contacted", hint: "Spoken to or messaged, no commitment", computed: false },
  { id: "callback", label: "Callback", hint: "Callback requested or booked", computed: false },
  { id: "interested", label: "Interested", hint: "Wants information or a next step", computed: false },
  { id: "appointment_set", label: "Appointment set", hint: "Appointment booked (upcoming)", computed: false },
  { id: "appointment_overdue", label: "Appointment overdue", hint: "Booked time has passed with no outcome logged", computed: true },
  { id: "close", label: "Close", hint: "Appointment held, working towards a paying client", computed: false },
  { id: "reengage", label: "Re-engage", hint: "Gone quiet for 7+ days", computed: true },
  { id: "won", label: "Won", hint: "Converted to paying client", computed: false },
  { id: "lost", label: "Lost / DNC", hint: "Not interested, wrong number or do-not-call", computed: false },
] as const;

export type StageId = (typeof STAGES)[number]["id"];
// The stages a person may drop a card onto. The two calculated ones can't be set by hand.
export type SettableStage = Exclude<StageId, "appointment_overdue" | "reengage">;

export const STAGE_LABEL: Record<string, string> = Object.fromEntries(STAGES.map((s) => [s.id, s.label]));
export const SETTABLE_STAGES = STAGES.filter((s) => !s.computed).map((s) => s.id) as SettableStage[];
const STAGE_IDS: string[] = STAGES.map((s) => s.id);

export const QUIET_DAYS = 7;

export type NextAction = "overdue" | "today" | "upcoming" | "none";
export type AppointmentFilter = "any" | "overdue" | "to_confirm";
export type ComplianceFilter = "suppressed" | "screened" | "outside_window";

export interface PipelineFilters {
  stage?: string[];
  disposition?: string[];
  campaign?: string[];
  agent?: string[];
  team?: string[];
  batch?: string[];
  compliance?: ComplianceFilter[];
  quiet_days?: number;
  last_contact_from?: string;
  last_contact_to?: string;
  next_action?: NextAction;
  appointment?: AppointmentFilter;
  appointment_from?: string;
  appointment_to?: string;
  attempts_eq?: number;
  attempts_min?: number;
  at_limit?: boolean;
  has_phone?: boolean;
  has_email?: boolean;
  has_website?: boolean;
  q?: string;
}

const LIST_KEYS = ["stage", "disposition", "campaign", "agent", "team", "batch", "compliance"] as const;
const INT_KEYS = ["quiet_days", "attempts_eq", "attempts_min"] as const;
const BOOL_KEYS = ["at_limit", "has_phone", "has_email", "has_website"] as const;
const DATE_KEYS = ["last_contact_from", "last_contact_to", "appointment_from", "appointment_to"] as const;
const NEXT: NextAction[] = ["overdue", "today", "upcoming", "none"];
const APPT: AppointmentFilter[] = ["any", "overdue", "to_confirm"];
const COMPLIANCE: ComplianceFilter[] = ["suppressed", "screened", "outside_window"];
const UUID_OR_WORD = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|none|unassigned)$/i;
const CODE = /^[a-z0-9_]{1,60}$/;
const DATE = /^\d{4}-\d{2}-\d{2}([T ][0-9:.+Z-]+)?$/;

type Params = Record<string, string | string[] | undefined> | URLSearchParams;

function get(p: Params, k: string): string | undefined {
  if (p instanceof URLSearchParams) return p.get(k) ?? undefined;
  const v = p[k];
  return Array.isArray(v) ? v[0] : v;
}

// Anything that doesn't validate is dropped, never passed on, so a hand-edited
// URL can't reach the database function with a malformed value.
export function parseFilters(p: Params): PipelineFilters {
  const f: PipelineFilters = {};
  for (const k of LIST_KEYS) {
    const raw = get(p, k);
    if (!raw) continue;
    let vals = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (k === "stage") vals = vals.filter((v) => STAGE_IDS.includes(v));
    else if (k === "disposition") vals = vals.filter((v) => CODE.test(v));
    else if (k === "compliance") vals = vals.filter((v) => (COMPLIANCE as string[]).includes(v));
    else vals = vals.filter((v) => UUID_OR_WORD.test(v));
    if (vals.length) (f as Record<string, unknown>)[k] = [...new Set(vals)].slice(0, 50);
  }
  for (const k of INT_KEYS) {
    const raw = get(p, k);
    if (raw && /^\d{1,4}$/.test(raw)) f[k] = Number(raw);
  }
  for (const k of BOOL_KEYS) {
    const raw = get(p, k);
    if (raw === "1" || raw === "true") f[k] = true;
    else if (raw === "0" || raw === "false") {
      if (k !== "at_limit") f[k] = false;
    }
  }
  for (const k of DATE_KEYS) {
    const raw = get(p, k);
    if (raw && DATE.test(raw)) f[k] = raw;
  }
  const next = get(p, "next_action");
  if (next && (NEXT as string[]).includes(next)) f.next_action = next as NextAction;
  const appt = get(p, "appointment");
  if (appt && (APPT as string[]).includes(appt)) f.appointment = appt as AppointmentFilter;
  const q = get(p, "q")?.trim();
  if (q) f.q = q.slice(0, 100);
  return f;
}

// A saved view stores filters as JSON; this turns them back into filters,
// re-validating every value on the way (so a stored view can't smuggle one in).
export function filtersFromJson(j: unknown): PipelineFilters {
  const rec = j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : {};
  const pairs = Object.entries(rec)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : String(v)] as [string, string]);
  return parseFilters(new URLSearchParams(pairs));
}

export function serializeFilters(f: PipelineFilters): URLSearchParams {
  const sp = new URLSearchParams();
  for (const k of LIST_KEYS) {
    const v = f[k];
    if (v && v.length) sp.set(k, v.join(","));
  }
  for (const k of INT_KEYS) if (f[k] !== undefined) sp.set(k, String(f[k]));
  for (const k of BOOL_KEYS) if (f[k] !== undefined) sp.set(k, f[k] ? "1" : "0");
  for (const k of DATE_KEYS) if (f[k]) sp.set(k, f[k] as string);
  if (f.next_action) sp.set("next_action", f.next_action);
  if (f.appointment) sp.set("appointment", f.appointment);
  if (f.q) sp.set("q", f.q);
  return sp;
}

// The JSON the database function reads (same keys; empty values left out).
export function toRpcFilters(f: PipelineFilters): Record<string, unknown> {
  return JSON.parse(JSON.stringify(f)) as Record<string, unknown>;
}

export function isEmpty(f: PipelineFilters): boolean {
  return Object.keys(f).length === 0;
}

export interface Chip {
  key: string;
  label: string;
}

// One removable chip per active filter, for the bar above the board.
export function chipsFor(f: PipelineFilters, names: { campaign?: Record<string, string>; agent?: Record<string, string>; team?: Record<string, string> } = {}): Chip[] {
  const chips: Chip[] = [];
  const list = (k: keyof PipelineFilters, title: string, map?: (v: string) => string) => {
    const v = f[k] as string[] | undefined;
    if (v?.length) chips.push({ key: k, label: `${title}: ${v.map((x) => map?.(x) ?? x).join(", ")}` });
  };
  list("stage", "Stage", (v) => STAGE_LABEL[v] ?? v);
  list("disposition", "Outcome", (v) => v.replace(/_/g, " "));
  list("campaign", "Campaign", (v) => (v === "none" ? "No campaign" : (names.campaign?.[v] ?? "Campaign")));
  list("agent", "Agent", (v) => (v === "unassigned" ? "Unassigned" : (names.agent?.[v] ?? "Agent")));
  list("team", "Team", (v) => names.team?.[v] ?? "Team");
  list("batch", "Import batch", () => "selected");
  list("compliance", "Compliance", (v) => ({ suppressed: "On suppression list", screened: "Screened", outside_window: "Outside calling hours" })[v] ?? v);
  if (f.quiet_days !== undefined) chips.push({ key: "quiet_days", label: `Quiet for ${f.quiet_days}+ days` });
  if (f.last_contact_from || f.last_contact_to)
    chips.push({ key: "last_contact", label: `Last contact: ${f.last_contact_from ?? "…"} to ${f.last_contact_to ?? "…"}` });
  if (f.next_action) chips.push({ key: "next_action", label: `Next action: ${f.next_action}` });
  if (f.appointment) chips.push({ key: "appointment", label: `Appointment: ${f.appointment.replace("_", " ")}` });
  if (f.appointment_from || f.appointment_to)
    chips.push({ key: "appointment_range", label: `Appointment: ${f.appointment_from ?? "…"} to ${f.appointment_to ?? "…"}` });
  if (f.attempts_eq !== undefined) chips.push({ key: "attempts_eq", label: `Attempts = ${f.attempts_eq}` });
  if (f.attempts_min !== undefined) chips.push({ key: "attempts_min", label: `Attempts ≥ ${f.attempts_min}` });
  if (f.at_limit) chips.push({ key: "at_limit", label: "At attempt limit" });
  if (f.has_phone !== undefined) chips.push({ key: "has_phone", label: f.has_phone ? "Has phone" : "No phone" });
  if (f.has_email !== undefined) chips.push({ key: "has_email", label: f.has_email ? "Has email" : "No email" });
  if (f.has_website !== undefined) chips.push({ key: "has_website", label: f.has_website ? "Has website" : "No website" });
  if (f.q) chips.push({ key: "q", label: `Search: "${f.q}"` });
  return chips;
}

export function removeChip(f: PipelineFilters, key: string): PipelineFilters {
  const next: PipelineFilters = { ...f };
  const drop = (...ks: (keyof PipelineFilters)[]) => ks.forEach((k) => delete next[k]);
  switch (key) {
    case "last_contact":
      drop("last_contact_from", "last_contact_to");
      break;
    case "appointment_range":
      drop("appointment_from", "appointment_to");
      break;
    default:
      drop(key as keyof PipelineFilters);
  }
  return next;
}

// Ready-made views, the same five the daily call sheet is split into.
// Defined here rather than stored per workspace so every workspace (and every
// new one) has them and they can't drift.
export const STARTER_VIEWS: { id: string; name: string; filters: PipelineFilters }[] = [
  { id: "overdue-appointments", name: "Overdue appointments", filters: { stage: ["appointment_overdue"] } },
  { id: "appointments-to-confirm", name: "Upcoming appointments to confirm", filters: { appointment: "to_confirm" } },
  { id: "close", name: "Close: appointment set, work to paying client", filters: { stage: ["close"] } },
  { id: "reengage", name: `Re-engage: quiet ${QUIET_DAYS}+ days`, filters: { stage: ["reengage"] } },
  { id: "callbacks-today", name: "Callbacks due today", filters: { stage: ["callback"], next_action: "today" } },
];
