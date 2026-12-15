import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/error-tracking", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/campaign-options", async () => await import("../campaign-options"));
vi.mock("@/lib/leads/intake-normalize", async () => await import("./intake-normalize"));

import { escapeLikePattern, processInbound, type InboundCampaignRow } from "./intake-process";

// Evaluates PostgreSQL ILIKE with default backslash escape character.
function pgIlikeMatch(value: string, pattern: string): boolean {
  let regex = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length) {
      regex += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (ch === "%") {
      regex += ".*";
    } else if (ch === "_") {
      regex += ".";
    } else {
      regex += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  regex += "$";
  return new RegExp(regex, "i").test(value);
}

const WS_ID = "11111111-1111-4111-8111-111111111111";
const CAMP_ID = "22222222-2222-4222-8222-222222222222";

const CAMPAIGNS: InboundCampaignRow[] = [
  { id: CAMP_ID, name: "UK Outreach", code: "UK-01", country: "GB", status: "active" },
];

interface FakeDbState {
  suppressedHashes?: Set<string>;
  leads?: { id: string; campaign_id: string; phone_hash: string; deleted_at: string | null }[];
  unphoned?: { id: string; campaign_id: string; email: string | null; deleted_at: string | null }[];
  failInsert?: boolean;
  insertedLeads?: Record<string, unknown>[];
  insertedUnphoned?: Record<string, unknown>[];
}

function makeFakeAdmin(state: FakeDbState) {
  state.insertedLeads = [];
  state.insertedUnphoned = [];

  return {
    from(table: string) {
      const filters: { col: string; op: string; val: unknown }[] = [];
      const builder = {
        select() {
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push({ col, op: "eq", val });
          return builder;
        },
        is(col: string, val: unknown) {
          filters.push({ col, op: "is", val });
          return builder;
        },
        ilike(col: string, pattern: string) {
          filters.push({ col, op: "ilike", val: pattern });
          return builder;
        },
        limit() {
          return builder;
        },
        async maybeSingle() {
          if (table === "suppression_list") {
            const hash = filters.find((f) => f.col === "phone_hash")?.val as string | undefined;
            return { data: hash && state.suppressedHashes?.has(hash) ? { id: "sup-1" } : null, error: null };
          }
          if (table === "leads") {
            const hash = filters.find((f) => f.col === "phone_hash")?.val as string | undefined;
            const requireNotDeleted = filters.some((f) => f.col === "deleted_at" && f.op === "is" && f.val === null);
            const hit = (state.leads ?? []).find(
              (l) => l.phone_hash === hash && (!requireNotDeleted || l.deleted_at === null),
            );
            return { data: hit ? { id: hit.id } : null, error: null };
          }
          if (table === "unphoned_contacts") {
            const pattern = filters.find((f) => f.col === "email" && f.op === "ilike")?.val as string | undefined;
            const requireNotDeleted = filters.some((f) => f.col === "deleted_at" && f.op === "is" && f.val === null);
            const hit = (state.unphoned ?? []).find(
              (u) => u.email !== null && (!requireNotDeleted || u.deleted_at === null) && Boolean(pattern && pgIlikeMatch(u.email, pattern)),
            );
            return { data: hit ? { id: hit.id } : null, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve: (v: { data: unknown; error: null }) => void) {
          if (table === "campaigns") return resolve({ data: CAMPAIGNS, error: null });
          if (table === "unphoned_contacts") {
            const requireNotDeleted = filters.some((f) => f.col === "deleted_at" && f.op === "is" && f.val === null);
            const rows = (state.unphoned ?? []).filter((u) => (!requireNotDeleted || u.deleted_at === null) && u.email !== null);
            return resolve({ data: rows, error: null });
          }
          return resolve({ data: [], error: null });
        },
        insert(row: Record<string, unknown>) {
          return {
            select() {
              return {
                async single() {
                  if (state.failInsert) return { data: null, error: { message: "db timeout" } };
                  if (table === "leads") {
                    state.insertedLeads!.push(row);
                    return { data: { id: "lead-new-1" }, error: null };
                  }
                  if (table === "unphoned_contacts") {
                    state.insertedUnphoned!.push(row);
                    return { data: { id: "contact-new-1" }, error: null };
                  }
                  return { data: null, error: { message: "unknown table" } };
                },
              };
            },
          };
        },
      };
      return builder;
    },
  };
}

describe("processInbound", () => {
  it("strictly requires consent: true and consent_text on every delivery", async () => {
    const admin = makeFakeAdmin({}) as never;
    const noConsent = await processInbound({
      admin,
      workspaceId: WS_ID,
      raw: { campaign_id: CAMP_ID, phone: "+447700900123", first_name: "Ada" },
      ip: "127.0.0.1",
      dryRun: false,
      defaultCampaignId: CAMP_ID,
      preloadedCampaigns: CAMPAIGNS,
    });
    expect(noConsent.status).toBe(400);
    expect(noConsent.outcome).toBe("invalid");

    const shortText = await processInbound({
      admin,
      workspaceId: WS_ID,
      raw: { campaign_id: CAMP_ID, phone: "+447700900123", consent: true, consent_text: "ok" },
      ip: "127.0.0.1",
      dryRun: false,
      preloadedCampaigns: CAMPAIGNS,
    });
    expect(shortText.status).toBe(400);
    expect(shortText.outcome).toBe("invalid");
  });

  it("sanitizes reserved source 'upload' to 'webhook' and creates a valid lead", async () => {
    const state: FakeDbState = {};
    const res = await processInbound({
      admin: makeFakeAdmin(state) as never,
      workspaceId: WS_ID,
      raw: {
        source: "upload",
        campaign_code: "UK-01",
        phone: "07700 900123",
        first_name: "Ada",
        last_name: "Lovelace",
        consent: true,
        consent_text: "Agreed to receive a follow-up call.",
      },
      ip: "127.0.0.1",
      dryRun: false,
      preloadedCampaigns: CAMPAIGNS,
    });
    expect(res.status).toBe(201);
    expect(res.outcome).toBe("created");
    expect(res.source).toBe("webhook");
    expect(state.insertedLeads?.[0]?.source).toBe("webhook");
    expect(state.insertedLeads?.[0]?.phone_e164).toBe("+447700900123");
  });

  it("ignores trashed leads on duplicate check and rejects active duplicates & suppressed numbers", async () => {
    const hash = createHash("sha256").update("+447700900123").digest("hex");

    // Trashed lead should NOT block re-submission
    const trashedState: FakeDbState = {
      leads: [{ id: "old-1", campaign_id: CAMP_ID, phone_hash: hash, deleted_at: "2026-12-01T00:00:00Z" }],
    };
    const afterTrash = await processInbound({
      admin: makeFakeAdmin(trashedState) as never,
      workspaceId: WS_ID,
      raw: { campaign_id: CAMP_ID, phone: "+447700900123", consent: true, consent_text: "Opted in on web form." },
      ip: "127.0.0.1",
      dryRun: false,
      preloadedCampaigns: CAMPAIGNS,
    });
    expect(afterTrash.status).toBe(201);

    // Active duplicate -> 409
    const dupState: FakeDbState = {
      leads: [{ id: "live-1", campaign_id: CAMP_ID, phone_hash: hash, deleted_at: null }],
    };
    const dupRes = await processInbound({
      admin: makeFakeAdmin(dupState) as never,
      workspaceId: WS_ID,
      raw: { campaign_id: CAMP_ID, phone: "+447700900123", consent: true, consent_text: "Opted in on web form." },
      ip: "127.0.0.1",
      dryRun: false,
      preloadedCampaigns: CAMPAIGNS,
    });
    expect(dupRes.status).toBe(409);
    expect(dupRes.outcome).toBe("duplicate");

    // Suppressed -> 422
    const supState: FakeDbState = { suppressedHashes: new Set([hash]) };
    const supRes = await processInbound({
      admin: makeFakeAdmin(supState) as never,
      workspaceId: WS_ID,
      raw: { campaign_id: CAMP_ID, phone: "+447700900123", consent: true, consent_text: "Opted in on web form." },
      ip: "127.0.0.1",
      dryRun: false,
      preloadedCampaigns: CAMPAIGNS,
    });
    expect(supRes.status).toBe(422);
    expect(supRes.outcome).toBe("suppressed");
  });

  it("dedupes unphoned contacts via escaped ILIKE without underscore or percent wildcard collisions", async () => {
    expect(escapeLikePattern("a_b%c\\d@example.com")).toBe("a\\_b\\%c\\\\d@example.com");
    const state: FakeDbState = {
      unphoned: [{ id: "u-1", campaign_id: CAMP_ID, email: "aXb@example.com", deleted_at: null }],
    };

    // Exact case-insensitive match -> 409 duplicate
    const dup = await processInbound({
      admin: makeFakeAdmin(state) as never,
      workspaceId: WS_ID,
      raw: {
        campaign_id: CAMP_ID,
        first_name: "Alice",
        email: "AXB@example.com",
        allow_unphoned: true,
        consent: true,
        consent_text: "Opted in via enquiry form.",
      },
      ip: "127.0.0.1",
      dryRun: false,
      preloadedCampaigns: CAMPAIGNS,
    });
    expect(dup.status).toBe(409);
    expect(dup.outcome).toBe("duplicate");

    // Underscore in email must NOT wildcard-match aXb@example.com -> 201 created
    const distinct = await processInbound({
      admin: makeFakeAdmin(state) as never,
      workspaceId: WS_ID,
      raw: {
        campaign_id: CAMP_ID,
        first_name: "Bob",
        email: "a_b@example.com",
        allow_unphoned: true,
        consent: true,
        consent_text: "Opted in via enquiry form.",
      },
      ip: "127.0.0.1",
      dryRun: false,
      preloadedCampaigns: CAMPAIGNS,
    });
    expect(distinct.status).toBe(201);
    expect(distinct.outcome).toBe("created");
    expect(state.insertedUnphoned?.[0]?.email).toBe("a_b@example.com");
  });

  it("returns outcome 'error' (500) on transient DB failure so batch routes return 5xx", async () => {
    const state: FakeDbState = { failInsert: true };
    const res = await processInbound({
      admin: makeFakeAdmin(state) as never,
      workspaceId: WS_ID,
      raw: { campaign_id: CAMP_ID, phone: "+447700900123", consent: true, consent_text: "Opted in on web form." },
      ip: "127.0.0.1",
      dryRun: false,
      preloadedCampaigns: CAMPAIGNS,
    });
    expect(res.status).toBe(500);
    expect(res.outcome).toBe("error");
  });
});

