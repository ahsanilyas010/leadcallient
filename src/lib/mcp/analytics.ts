// Pure aggregation for the MCP "decide" tools. No I/O, so it is unit tested
// directly (analytics.test.ts). Connect and conversion follow the same rule
// as the Performance page (src/lib/reports/call-report.ts): a call connects
// when its disposition's outcome group is "connect" or "conversion".

export interface CallFact {
  campaignId: string | null;
  agentId: string;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  outcomeGroup: string | null; // connect | no_connect | dnc | conversion | null (not yet disposed)
  outcomeLabel: string | null;
}

export interface CallTotals {
  dials: number;
  connects: number;
  conversions: number;
  dnc: number;
  undisposed: number;
  talkMinutes: number;
  connectRate: number | null; // 0..1, null when no dials
  conversionRate: number | null; // conversions per connect, null when no connects
}

export function talkSeconds(c: Pick<CallFact, "answeredAt" | "endedAt">): number {
  if (!c.answeredAt || !c.endedAt) return 0;
  const s = Math.round((Date.parse(c.endedAt) - Date.parse(c.answeredAt)) / 1000);
  return Number.isFinite(s) && s > 0 ? s : 0;
}

export function isConnect(group: string | null): boolean {
  return group === "connect" || group === "conversion";
}

function ratio(a: number, b: number): number | null {
  return b > 0 ? Math.round((a / b) * 1000) / 1000 : null;
}

export function totals(calls: CallFact[]): CallTotals {
  let connects = 0;
  let conversions = 0;
  let dnc = 0;
  let undisposed = 0;
  let talk = 0;
  for (const c of calls) {
    if (isConnect(c.outcomeGroup)) connects++;
    if (c.outcomeGroup === "conversion") conversions++;
    if (c.outcomeGroup === "dnc") dnc++;
    if (!c.outcomeGroup) undisposed++;
    talk += talkSeconds(c);
  }
  return {
    dials: calls.length,
    connects,
    conversions,
    dnc,
    undisposed,
    talkMinutes: Math.round(talk / 60),
    connectRate: ratio(connects, calls.length),
    conversionRate: ratio(conversions, connects),
  };
}

export function topOutcomes(calls: CallFact[], n = 8): { outcome: string; calls: number }[] {
  const m = new Map<string, number>();
  for (const c of calls) {
    const k = c.outcomeLabel ?? "Not yet disposed";
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()]
    .map(([outcome, count]) => ({ outcome, calls: count }))
    .sort((a, b) => b.calls - a.calls || a.outcome.localeCompare(b.outcome))
    .slice(0, n);
}

export function groupBy<K>(calls: CallFact[], key: (c: CallFact) => K): Map<K, CallFact[]> {
  const m = new Map<K, CallFact[]>();
  for (const c of calls) {
    const k = key(c);
    const list = m.get(k);
    if (list) list.push(c);
    else m.set(k, [c]);
  }
  return m;
}

export interface AgentLine extends CallTotals {
  agentId: string;
  activeDays: number;
  dialsPerActiveDay: number;
  avgTalkMinutesPerConnect: number | null;
}

export function agentLines(calls: CallFact[], timeZone: string): AgentLine[] {
  const fmt = dayFormatter(timeZone);
  return [...groupBy(calls, (c) => c.agentId).entries()]
    .map(([agentId, list]) => {
      const t = totals(list);
      const days = new Set(list.map((c) => fmt.format(new Date(c.startedAt)))).size;
      const talk = list.reduce((s, c) => s + talkSeconds(c), 0);
      return {
        agentId,
        ...t,
        activeDays: days,
        dialsPerActiveDay: days > 0 ? Math.round(list.length / days) : 0,
        avgTalkMinutesPerConnect: t.connects > 0 ? Math.round((talk / 60 / t.connects) * 10) / 10 : null,
      };
    })
    .sort((a, b) => b.conversions - a.conversions || b.connects - a.connects || b.dials - a.dials);
}

function dayFormatter(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
}

export function safeTimeZone(tz: string | null | undefined, fallback = "UTC"): string {
  if (!tz) return fallback;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return fallback;
  }
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface HourLine {
  hour: number; // 0..23 in the chosen time zone
  dials: number;
  connects: number;
  conversions: number;
  connectRate: number | null;
}

export function hourLines(calls: CallFact[], timeZone: string): { hours: HourLine[]; weekdays: (Omit<HourLine, "hour"> & { day: string })[] } {
  const hourFmt = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" });
  const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" });
  const hours: HourLine[] = Array.from({ length: 24 }, (_, hour) => ({ hour, dials: 0, connects: 0, conversions: 0, connectRate: null }));
  const days = WEEKDAYS.map((day) => ({ day, dials: 0, connects: 0, conversions: 0, connectRate: null as number | null }));
  for (const c of calls) {
    const d = new Date(c.startedAt);
    const h = Number(hourFmt.format(d)) % 24;
    const wd = WEEKDAYS.indexOf(dayFmt.format(d));
    for (const line of [hours[h], wd >= 0 ? days[wd] : null]) {
      if (!line) continue;
      line.dials++;
      if (isConnect(c.outcomeGroup)) line.connects++;
      if (c.outcomeGroup === "conversion") line.conversions++;
    }
  }
  for (const l of [...hours, ...days]) l.connectRate = ratio(l.connects, l.dials);
  return { hours, weekdays: days };
}

// The best hours to call: highest connect rate among hours with enough dials
// to mean something.
export function bestHours(hours: HourLine[], minDials = 20, n = 3): HourLine[] {
  return hours
    .filter((h) => h.dials >= minDials)
    .sort((a, b) => (b.connectRate ?? 0) - (a.connectRate ?? 0) || b.dials - a.dials)
    .slice(0, n);
}

export interface LeadFact {
  sourceKey: string; // data source id, or "upload:<source text>", or "unknown"
  status: string;
  attempts: number;
}

export interface SourceLine {
  sourceKey: string;
  leads: number;
  dialed: number;
  qualified: number;
  converted: number;
  rejected: number;
  qualifiedRate: number | null; // (qualified + converted) per dialed lead
  rejectedRate: number | null; // rejected per dialed lead
}

export function sourceLines(leads: LeadFact[]): SourceLine[] {
  const m = new Map<string, SourceLine>();
  for (const l of leads) {
    const s =
      m.get(l.sourceKey) ??
      { sourceKey: l.sourceKey, leads: 0, dialed: 0, qualified: 0, converted: 0, rejected: 0, qualifiedRate: null, rejectedRate: null };
    s.leads++;
    if (l.attempts > 0) s.dialed++;
    if (l.status === "qualified") s.qualified++;
    if (l.status === "converted") s.converted++;
    if (l.status === "rejected") s.rejected++;
    m.set(l.sourceKey, s);
  }
  for (const s of m.values()) {
    s.qualifiedRate = ratio(s.qualified + s.converted, s.dialed);
    s.rejectedRate = ratio(s.rejected, s.dialed);
  }
  return [...m.values()].sort((a, b) => b.leads - a.leads);
}

// "+92 300 1234567" -> "•••4567". MCP never returns full phone numbers.
export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 4 ? `•••${digits.slice(-4)}` : "•••";
}

// Free text for PostgREST or()/ilike: drop the characters that would break the
// filter syntax, then escape LIKE wildcards.
export function searchTerm(q: string | null | undefined): string | null {
  if (!q) return null;
  const cleaned = q.replace(/[,()*:"'\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  if (cleaned.length < 2) return null;
  return cleaned.replace(/[%_]/g, "\\$&");
}
