"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Bot, Copy, KeyRound, Loader2 } from "lucide-react";
import { createApiKey, revokeApiKeyAction } from "@/lib/actions/api-keys";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface ApiKeyListItem {
  id: string;
  name: string;
  key_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

function copy(text: string) {
  void navigator.clipboard.writeText(text).then(
    () => toast.success("Copied."),
    () => toast.error("Could not copy. Select the text and copy it by hand."),
  );
}

function CodeBlock({ label, text }: { label: string; text: string }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-ink">{label}</span>
        <Button type="button" size="sm" variant="ghost" onClick={() => copy(text)}>
          <Copy className="mr-1 h-3 w-3" /> Copy
        </Button>
      </div>
      <pre className="overflow-x-auto whitespace-pre rounded-md bg-canvas p-3 text-[11px] leading-relaxed text-ink">{text}</pre>
    </div>
  );
}

export function ApiMcpTab(props: {
  origin: string;
  isManager: boolean;
  migrationPending: boolean;
  keys: ApiKeyListItem[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [testKey, setTestKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  const url = `${props.origin}/api/mcp`;
  const shownKey = freshKey ?? "lck_YOUR_KEY";
  const claudeCode = `claude mcp add --transport http leadcallient ${url} \\\n  --header "Authorization: Bearer ${shownKey}"`;
  const cursor = JSON.stringify(
    { mcpServers: { leadcallient: { url, headers: { Authorization: `Bearer ${shownKey}` } } } },
    null,
    2,
  );
  const desktop = JSON.stringify(
    {
      mcpServers: {
        leadcallient: {
          command: "npx",
          args: ["-y", "mcp-remote", url, "--header", `Authorization:Bearer ${shownKey}`],
        },
      },
    },
    null,
    2,
  );

  function create() {
    start(async () => {
      const res = await createApiKey({ name });
      if (res.error || !res.key) {
        toast.error(res.error ?? "Could not create the key.");
        return;
      }
      setFreshKey(res.key);
      setTestKey(res.key);
      setName("");
      toast.success("Key created. Copy it now: it won't be shown again.");
      router.refresh();
    });
  }

  function revoke(id: string) {
    start(async () => {
      const res = await revokeApiKeyAction({ id });
      if (res.error) toast.error(res.error);
      else toast.success("Key revoked. Anything using it stops working now.");
      router.refresh();
    });
  }

  async function test() {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${testKey.trim()}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      const body = (await res.json().catch(() => null)) as
        | { result?: { tools?: { name: string }[] }; error?: { message?: string } }
        | null;
      if (res.ok && body?.result?.tools) {
        setTestResult(`Connected. ${body.result.tools.length} tools available: ${body.result.tools.map((t) => t.name).join(", ")}.`);
      } else {
        setTestResult(`Not connected (${res.status}): ${body?.error?.message ?? "no answer from the server"}`);
      }
    } catch {
      setTestResult("Not connected: the request failed.");
    } finally {
      setTesting(false);
    }
  }

  const active = props.keys.filter((k) => !k.revoked_at);
  const revoked = props.keys.filter((k) => k.revoked_at);

  return (
    <div className="space-y-4">
      {props.migrationPending && (
        <div className="rounded-lg border border-warning/40 bg-warning-tint px-4 py-3 text-xs text-ink">
          <strong>Database setup pending (migration 126):</strong> apply{" "}
          <code>supabase/migrations/00000000000126_api_keys.sql</code> to create API keys.
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Bot className="h-4 w-4" /> Ask your data from Claude, ChatGPT or Cursor (MCP)
          </CardTitle>
          <CardDescription>
            Connect an AI assistant to LeadCallient and ask in plain words: which campaign is doing best, which agents need
            coaching, when to call, which leads are going stale, which callbacks were missed. Read-only: it cannot change,
            dial or delete anything. Phone numbers are masked and each answer returns at most 25 leads.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="space-y-1">
            <Label>Server address</Label>
            <div className="flex gap-2">
              <Input readOnly value={url} className="font-mono text-xs" />
              <Button type="button" variant="secondary" onClick={() => copy(url)}>
                <Copy className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <CodeBlock label="Claude Code (terminal)" text={claudeCode} />
          <CodeBlock label="Cursor (.cursor/mcp.json)" text={cursor} />
          <CodeBlock label="Claude Desktop (claude_desktop_config.json)" text={desktop} />
          <p className="text-xs text-muted">
            Sign-in without a key, for Claude and ChatGPT connectors on the web, is coming next.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <KeyRound className="h-4 w-4" /> API keys
          </CardTitle>
          <CardDescription>
            A key reads this whole company&apos;s data. Give each person or tool its own key, and revoke it when it is no
            longer needed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          {props.isManager ? (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[220px] flex-1 space-y-1">
                <Label htmlFor="api-key-name">Key name</Label>
                <Input
                  id="api-key-name"
                  placeholder="Claude - Ahsan"
                  value={name}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <Button type="button" onClick={create} disabled={pending || !name.trim() || props.migrationPending}>
                {pending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Create key
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">Only an admin or ops manager can create or revoke keys.</p>
          )}

          {freshKey && (
            <div className="space-y-2 rounded-lg border border-brand-blue/40 bg-canvas p-3">
              <div className="text-xs font-semibold text-ink">Your new key. Copy it now: it won&apos;t be shown again.</div>
              <div className="flex gap-2">
                <Input readOnly value={freshKey} className="font-mono text-xs" />
                <Button type="button" variant="secondary" onClick={() => copy(freshKey)}>
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}

          <div className="divide-y divide-line rounded-lg border border-line">
            {active.length === 0 && <div className="px-3 py-3 text-xs text-muted">No active keys.</div>}
            {active.map((k) => (
              <div key={k.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div>
                  <div className="font-medium text-ink">{k.name}</div>
                  <div className="font-mono text-[11px] text-muted">
                    {k.key_prefix}… · created {new Date(k.created_at).toLocaleDateString()} ·{" "}
                    {k.last_used_at ? `last used ${new Date(k.last_used_at).toLocaleString()}` : "never used"}
                  </div>
                </div>
                {props.isManager && (
                  <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => revoke(k.id)}>
                    Revoke
                  </Button>
                )}
              </div>
            ))}
            {revoked.map((k) => (
              <div key={k.id} className="flex items-center justify-between gap-2 px-3 py-2 opacity-60">
                <div className="text-xs">
                  {k.name} <span className="font-mono">{k.key_prefix}…</span>
                </div>
                <Badge variant="neutral">Revoked</Badge>
              </div>
            ))}
          </div>

          <div className="space-y-1">
            <Label htmlFor="api-key-test">Test connection</Label>
            <div className="flex gap-2">
              <Input
                id="api-key-test"
                type="password"
                placeholder="Paste a key (lck_...)"
                value={testKey}
                onChange={(e) => setTestKey(e.target.value)}
                className="font-mono text-xs"
              />
              <Button type="button" variant="secondary" onClick={test} disabled={testing || !testKey.trim()}>
                {testing && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Test
              </Button>
            </div>
            {testResult && <p className="text-xs text-muted">{testResult}</p>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
