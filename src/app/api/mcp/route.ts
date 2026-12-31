import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticateMcp } from "@/lib/mcp/auth";
import { buildMcpServer } from "@/lib/mcp/server";

// LeadCallient MCP server (Streamable HTTP, stateless). Each POST is
// authenticated by its API key and handled by a fresh server and transport,
// so nothing is kept between requests and it works across serverless
// instances. GET (a standing event stream) and DELETE (ending a session) are
// not offered in stateless mode, so they return 405.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const auth = await authenticateMcp(req);
  if ("response" in auth) return auth.response;

  const server = buildMcpServer(auth.ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    void server.close().catch(() => {});
  }
}

function notAllowed() {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }), {
    status: 405,
    headers: { "content-type": "application/json", Allow: "POST" },
  });
}

export const GET = notAllowed;
export const DELETE = notAllowed;
