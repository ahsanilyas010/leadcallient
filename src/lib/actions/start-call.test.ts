import { beforeEach, describe, expect, it, vi } from "vitest";

const LEAD = "11111111-1111-4111-8111-111111111111";
const LEAD_PHONE = "+12025550101";
const OWNED = "+12025550102";

const h = vi.hoisted(() => ({
  workspace: {} as Record<string, unknown>,
  lead: {} as Record<string, unknown>,
  campaign: {} as Record<string, unknown>,
  tables: [] as string[],
  inserted: [] as Record<string, unknown>[],
  createCall: vi.fn(),
}));

// Enough of the query builder for startCall: every step chains, and awaiting
// it gives the rows for that table.
function fakeDb() {
  return {
    from(table: string) {
      h.tables.push(table);
      let inserting = false;
      const rows = () => {
        if (table === "leads") return h.lead;
        if (table === "campaigns") return h.campaign;
        if (table === "twilio_numbers") return [{ phone_number: OWNED, capabilities: { voice: true } }];
        return inserting ? { id: "call-1" } : [];
      };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "in", "order", "limit", "update"]) q[m] = () => q;
      q.insert = (r: Record<string, unknown>) => {
        inserting = true;
        h.inserted.push(r);
        return q;
      };
      q.maybeSingle = q.single = async () => ({ data: rows(), error: null });
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok);
      return q;
    },
  };
}

vi.mock("twilio", () => ({ default: () => ({ calls: { create: h.createCall } }) }));
vi.mock("@/lib/auth/current-profile", () => ({ requireRealProfile: async () => ({ id: "agent-1", role: "agent", workspace_id: "ws-1" }) }));
vi.mock("@/lib/workspace/current", () => ({ getCurrentWorkspace: async () => h.workspace }));
vi.mock("@/lib/workspace/access", () => ({ accessFromRow: (w: { locked?: boolean }) => w }));
vi.mock("@/lib/access", () => ({ isLocked: (a: { locked?: boolean }) => a.locked === true }));
vi.mock("@/lib/supabase/real", () => ({ createRealClient: async () => fakeDb() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => fakeDb() }));
vi.mock("@/lib/twilio/calls", () => ({ applyToCall: vi.fn(), loadTwilioCall: vi.fn() }));
vi.mock("@/lib/twilio/credentials", () => ({
  clientIdentity: (id: string) => id.replace(/-/g, "_"),
  getTwilioCredentials: async () => ({ accountSid: "AC", authToken: "t", apiKeySid: "SK", callerIdDefault: OWNED }),
}));

import { startCall } from "./start-call";

beforeEach(() => {
  h.workspace = { id: "ws-1", status: "active" };
  h.lead = { id: LEAD, campaign_id: "c-1", claimed_by: "agent-1", phone_e164: LEAD_PHONE };
  h.campaign = { caller_id: null };
  h.tables = [];
  h.inserted = [];
  h.createCall.mockReset().mockResolvedValue({ sid: "CA_agent" });
});

describe("startCall", () => {
  it("stays on Zoom, untouched by Twilio, before migration 130", async () => {
    const res = await startCall(LEAD, "zoom");
    expect(res).toEqual({ callId: "call-1", number: LEAD_PHONE, callerId: null });
    expect(h.inserted).toEqual([expect.objectContaining({ provider: "zoom", from_number: null, status: "initiated" })]);
    expect(h.createCall).not.toHaveBeenCalled();
    expect(h.tables.some((t) => t.startsWith("twilio"))).toBe(false);
  });

  it("records the call, then rings the agent's browser with an address holding only the call id", async () => {
    h.workspace.phone_provider = "twilio";
    const order: number[] = [];
    h.createCall.mockImplementation(async () => {
      order.push(h.inserted.length);
      return { sid: "CA_agent" };
    });
    expect(await startCall(LEAD, "twilio")).toMatchObject({ callId: "call-1", legSid: "CA_agent", callerId: OWNED });
    expect(order).toEqual([1]);
    expect(h.inserted[0]).toMatchObject({ provider: "twilio", to_number: LEAD_PHONE, from_number: OWNED });
    const args = h.createCall.mock.calls[0]![0];
    expect(args.to).toBe("client:agent_1");
    expect(args.url).toMatch(/\/api\/twilio\/voice\/call-1$/);
  });

  it("refuses a campaign caller ID the company doesn't own, before recording anything", async () => {
    h.workspace.phone_provider = "twilio";
    h.campaign = { caller_id: "+12025550199" };
    expect((await startCall(LEAD, "twilio")).error).toContain("not one of your Twilio numbers");
    expect(h.inserted).toEqual([]);
    expect(h.createCall).not.toHaveBeenCalled();
  });

  it.each(["zoom", "twilio"] as const)("keeps every gate on %s", async (provider) => {
    const open = () => ({ id: "ws-1", status: "active", phone_provider: provider });
    h.workspace = { ...open(), locked: true };
    expect((await startCall(LEAD, provider)).error).toContain("trial has ended");
    h.workspace = { ...open(), status: "suspended" };
    expect((await startCall(LEAD, provider)).error).toContain("suspended");
    h.workspace = open();
    h.lead.claimed_by = "someone-else";
    expect((await startCall(LEAD, provider)).error).toContain("isn't claimed by you");
    expect(h.inserted).toEqual([]);
    expect(h.createCall).not.toHaveBeenCalled();
  });

  it("asks for a reload when the screen still shows the other phone", async () => {
    h.workspace.phone_provider = "twilio";
    expect((await startCall(LEAD, "zoom")).error).toContain("Reload");
  });
});
