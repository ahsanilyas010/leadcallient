import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRealRateLimit } from "@/lib/rate-limit";
import { isLocked } from "@/lib/access";
import { accessFromRow, ACCESS_COLUMNS } from "@/lib/workspace/access";
import { bearerKey, hashApiKey } from "./keys";
import { findActiveKeyByHash, touchApiKey } from "./store";
import type { McpContext } from "./data";

// Authenticates one MCP request by its API key. Returns the context to run
// tools under, or the HTTP response to send instead.

const PER_IP_PER_MINUTE = 300;
const PER_KEY_PER_MINUTE = 120;

function deny(status: number, message: string, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

export async function authenticateMcp(req: Request): Promise<{ ctx: McpContext; keyName: string } | { response: Response }> {
  const challenge = { "WWW-Authenticate": 'Bearer realm="LeadCallient MCP"' };

  if (!(await checkRealRateLimit("mcp-ip", clientIp(req), PER_IP_PER_MINUTE, 60))) {
    return { response: deny(429, "Too many requests. Wait a minute and try again.", { "Retry-After": "60" }) };
  }

  const key = bearerKey(req.headers.get("authorization"));
  if (!key) {
    return { response: deny(401, "Missing API key. Send it as: Authorization: Bearer lck_...", challenge) };
  }

  const row = await findActiveKeyByHash(hashApiKey(key));
  if (!row) return { response: deny(401, "This API key is not valid or was revoked.", challenge) };

  const { data: ws } = await createServiceClient()
    .from("workspaces")
    .select(`id, status, ${ACCESS_COLUMNS}`)
    .eq("id", row.workspace_id)
    .maybeSingle();
  if (!ws) return { response: deny(401, "This API key is not valid or was revoked.", challenge) };
  if (ws.status === "suspended" || ws.status === "canceled") {
    return { response: deny(403, "This company's LeadCallient account is not active.") };
  }
  if (isLocked(accessFromRow(ws))) {
    return { response: deny(403, "This company's LeadCallient trial has ended. Ask the account owner to continue the plan.") };
  }

  if (!(await checkRealRateLimit("mcp-key", row.id, PER_KEY_PER_MINUTE, 60))) {
    return { response: deny(429, "This API key made too many requests. Wait a minute and try again.", { "Retry-After": "60" }) };
  }

  void touchApiKey(row.id).catch(() => {});
  return { ctx: { workspaceId: row.workspace_id, apiKeyId: row.id }, keyName: row.name };
}

// Every tool call is written to the company's audit log with the key, the
// tool and the ids it was given (never free text, which may hold personal data).
export async function logMcpCall(ctx: McpContext, tool: string, args: Record<string, unknown>, ok: boolean): Promise<void> {
  const ids: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k.endsWith("_id") || k === "days" || k === "limit" || k === "status" || k === "hours_ahead" || k === "only_overdue") ids[k] = v;
    else if (v !== undefined) ids[k] = "(given)";
  }
  try {
    await createServiceClient()
      .from("audit_log")
      .insert({
        actor_id: null,
        workspace_id: ctx.workspaceId,
        action: "mcp_call",
        entity_type: "api_key",
        entity_id: ctx.apiKeyId,
        after_data: { tool, args: ids, ok } as never,
      });
  } catch {
    // Logging must never break the tool call.
  }
}
