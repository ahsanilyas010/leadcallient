"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ArrowLeft, Check, CheckCheck, Clock, FileDown, Loader2, Send, TriangleAlert, UserPlus } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { addChatAsLead, listChats, openChat, sendWhatsappReply } from "@/lib/actions/whatsapp";
import { chatTitle, REPLY_WINDOW_MS, type ChatMessage, type ChatRow } from "@/lib/whatsapp/types";
import { fmtDateTime, fmtRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

interface NumberOption {
  id: string;
  label: string;
  display_phone: string;
}

const selectClass = "h-9 rounded-md border border-line bg-white px-2 text-sm text-ink shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue";

function Ticks({ m }: { m: ChatMessage }) {
  const label = { queued: "Sending", sent: "Sent", delivered: "Delivered", read: "Read", failed: "Not sent", received: "" }[m.status];
  const Icon = m.status === "queued" ? Clock : m.status === "failed" ? TriangleAlert : m.status === "sent" ? Check : CheckCheck;
  return (
    <span className={cn("inline-flex items-center gap-1", m.status === "read" && "text-brand-blue", m.status === "failed" && "text-danger")}>
      <Icon className="h-3 w-3" aria-hidden /> {label}
    </span>
  );
}

function Media({ m }: { m: ChatMessage }) {
  if (!m.media_id) return null;
  const src = `/api/whatsapp/media/${m.id}`;
  if (m.type === "image" || m.type === "sticker") {
    // eslint-disable-next-line @next/next/no-img-element -- private, signed-in-only file; the image optimiser can't fetch it
    return <img src={src} alt={m.body ?? "Photo"} loading="lazy" className="mb-1 max-h-64 rounded-lg" />;
  }
  if (m.type === "audio") return <audio controls preload="none" src={src} className="mb-1 max-w-full" />;
  if (m.type === "video") return <video controls preload="none" src={src} className="mb-1 max-h-64 rounded-lg" />;
  return (
    <a href={src} className="mb-1 inline-flex items-center gap-1.5 font-medium text-brand-blue underline">
      <FileDown className="h-4 w-4" /> {m.media_name ?? "Download file"}
    </a>
  );
}

export function WhatsappInbox({
  workspaceId,
  timezone,
  numbers,
  initialChats,
  initialError,
  initialChatId,
  campaigns,
}: {
  workspaceId: string;
  timezone: string | null;
  numbers: NumberOption[];
  initialChats: ChatRow[];
  initialError: string | null;
  initialChatId: string | null;
  campaigns: { id: string; name: string }[];
}) {
  const [chats, setChats] = useState(initialChats);
  const [error, setError] = useState(initialError);
  const [numberId, setNumberId] = useState("");
  const [chat, setChat] = useState<ChatRow | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  // What was typed is kept per chat, so switching never sends it to the wrong person.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [now, setNow] = useState(() => Date.now());
  const [sending, startSend] = useTransition();
  const [adding, startAdd] = useTransition();
  const [campaignId, setCampaignId] = useState("");
  const openId = useRef<string | null>(null);
  const filter = useRef("");
  const end = useRef<HTMLDivElement>(null);

  const refreshList = useCallback(async () => {
    const wanted = filter.current;
    const res = await listChats(wanted || null).catch(() => null);
    if (!res || filter.current !== wanted) return;
    setError(res.error ?? null);
    if (!res.error) setChats(res.chats);
  }, []);

  const refreshChat = useCallback(async (id: string) => {
    const res = await openChat(id).catch(() => null);
    // The person may have moved to another chat while this was loading.
    if (openId.current !== id) return;
    if (!res?.chat) {
      setError(res?.error ?? "The chat could not be loaded.");
      return;
    }
    setChat(res.chat);
    setMessages(res.messages);
  }, []);

  const select = useCallback(
    async (id: string) => {
      openId.current = id;
      setLoading(true);
      setChat(null);
      setMessages([]);
      await refreshChat(id);
      if (openId.current === id) setLoading(false);
      setChats((list) => list.map((c) => (c.id === id ? { ...c, unread_count: 0 } : c)));
    },
    [refreshChat],
  );

  useEffect(() => {
    if (initialChatId) void select(initialChatId);
  }, [initialChatId, select]);

  // Live updates, with a slow refresh in case the connection drops.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void refreshList();
        if (openId.current && document.visibilityState === "visible") void refreshChat(openId.current);
      }, 300);
    };
    const supabase = createClient();
    const scope = { event: "*" as const, schema: "public", filter: `workspace_id=eq.${workspaceId}` };
    const channel = supabase
      .channel(`whatsapp-${workspaceId}`)
      .on("postgres_changes", { ...scope, table: "whatsapp_conversations" }, soon)
      .on("postgres_changes", { ...scope, table: "whatsapp_messages" }, soon)
      .subscribe();
    const poll = setInterval(() => {
      setNow(Date.now());
      soon();
    }, 60_000);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      void supabase.removeChannel(channel);
    };
  }, [workspaceId, refreshList, refreshChat]);

  const lastId = messages.at(-1)?.id;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [lastId]);

  const draft = chat ? (drafts[chat.id] ?? "") : "";
  const canReply = Boolean(chat?.last_inbound_at && now - Date.parse(chat.last_inbound_at) < REPLY_WINDOW_MS);

  function send() {
    if (!chat || !draft.trim() || sending) return;
    const id = chat.id;
    startSend(async () => {
      const res = await sendWhatsappReply(id, draft).catch(() => ({ ok: false, error: "The connection dropped. Check the chat before sending again." }));
      // Keep anything typed while it was sending.
      if (res.ok) setDrafts((d) => (d[id] === draft ? { ...d, [id]: "" } : d));
      else toast.error(res.error ?? "The message could not be sent.");
      if (openId.current === id) await refreshChat(id);
      void refreshList();
    });
  }

  function addLead() {
    if (!chat || !campaignId) return;
    const id = chat.id;
    startAdd(async () => {
      const res = await addChatAsLead(id, campaignId).catch(() => ({ ok: false, error: "The lead could not be added." }));
      if (!res.ok) {
        toast.error(res.error ?? "The lead could not be added.");
        return;
      }
      toast.success("Lead added.");
      await refreshChat(id);
      void refreshList();
    });
  }

  return (
    <div className="flex h-full min-h-[32rem] flex-col gap-3 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-xl font-semibold text-ink">WhatsApp</h2>
        {numbers.length > 1 && (
          <select
            aria-label="Show chats from"
            className={selectClass}
            value={numberId}
            onChange={(e) => {
              filter.current = e.target.value;
              setNumberId(e.target.value);
              void refreshList();
            }}
          >
            <option value="">All numbers</option>
            {numbers.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label} ({n.display_phone})
              </option>
            ))}
          </select>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl border border-line bg-white shadow-sm">
        <ul aria-label="Chats" className={cn("w-full shrink-0 overflow-y-auto border-line md:w-80 md:border-r", (chat || loading) && "hidden md:block")}>
          {chats.length === 0 && <li className="p-6 text-center text-sm text-muted">No chats yet. New messages appear here.</li>}
          {chats.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => void select(c.id)}
                aria-current={chat?.id === c.id ? "true" : undefined}
                className={cn("flex w-full flex-col gap-1 border-b border-line px-4 py-3 text-left hover:bg-canvas", chat?.id === c.id && "bg-brand-blue-tint")}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className={cn("truncate text-sm text-ink", c.unread_count > 0 ? "font-semibold" : "font-medium")}>{chatTitle(c)}</span>
                  <span className="shrink-0 text-xs text-muted">{fmtRelative(c.last_message_at, now, timezone)}</span>
                </span>
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs text-muted">
                    {c.last_direction === "out" ? "You: " : ""}
                    {c.last_preview}
                  </span>
                  {c.unread_count > 0 && (
                    <Badge variant="confirm" aria-label={`${c.unread_count} unread`}>
                      {c.unread_count}
                    </Badge>
                  )}
                </span>
                {numbers.length > 1 && <span className="text-[11px] text-muted">{c.whatsapp_numbers?.label}</span>}
              </button>
            </li>
          ))}
        </ul>

        <section className={cn("min-w-0 flex-1 flex-col", chat || loading ? "flex" : "hidden md:flex")} aria-label="Chat">
          {loading ? (
            <Loader2 className="m-auto h-5 w-5 animate-spin text-muted" aria-label="Loading" />
          ) : !chat ? (
            <p className="m-auto text-sm text-muted">Choose a chat.</p>
          ) : (
            <>
              <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="md:hidden"
                  aria-label="Back to chats"
                  onClick={() => {
                    openId.current = null;
                    setChat(null);
                  }}
                >
                  <ArrowLeft className="h-4 w-4" />
                </Button>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-ink">{chatTitle(chat)}</div>
                  <div className="truncate text-xs text-muted">
                    {chat.contact_phone ?? "Phone number hidden by WhatsApp"} · on {chat.whatsapp_numbers?.label}
                  </div>
                </div>
                {!chat.lead_id && campaigns.length > 0 && (
                  <div className="flex items-center gap-2">
                    <select aria-label="Campaign for the new lead" className={selectClass} value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
                      <option value="">Campaign...</option>
                      {campaigns.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <Button type="button" size="sm" variant="secondary" disabled={!campaignId || adding} onClick={addLead}>
                      {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />} Add as lead
                    </Button>
                  </div>
                )}
              </header>

              <div className="flex-1 space-y-2 overflow-y-auto bg-canvas p-4" role="log" aria-label="Messages">
                {messages.map((m) => (
                  <div key={m.id} className={cn("flex", m.direction === "out" ? "justify-end" : "justify-start")}>
                    <div
                      className={cn(
                        "max-w-[80%] rounded-2xl px-3 py-2 text-sm text-ink shadow-sm",
                        m.direction === "out" ? "rounded-br-sm bg-brand-green-tint" : "rounded-bl-sm border border-line bg-white",
                      )}
                    >
                      <Media m={m} />
                      {m.body ? (
                        <p className="whitespace-pre-wrap break-words">{m.body}</p>
                      ) : (
                        !m.media_id && <p className="italic text-muted">This kind of message can only be seen in WhatsApp.</p>
                      )}
                      <div className="mt-1 flex items-center justify-end gap-2 text-[11px] text-muted">
                        {fmtDateTime(m.occurred_at, timezone)} {m.direction === "out" && <Ticks m={m} />}
                      </div>
                      {m.status === "failed" && m.error && <p className="mt-1 text-xs text-danger">{m.error}</p>}
                    </div>
                  </div>
                ))}
                <div ref={end} />
              </div>

              {canReply ? (
                <form
                  className="flex items-end gap-2 border-t border-line p-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    send();
                  }}
                >
                  <Textarea
                    aria-label="Reply"
                    placeholder={`Reply from ${chat.whatsapp_numbers?.label ?? "this number"}`}
                    rows={2}
                    maxLength={4096}
                    value={draft}
                    onChange={(e) => {
                      const v = e.target.value;
                      setDrafts((d) => ({ ...d, [chat.id]: v }));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        send();
                      }
                    }}
                  />
                  <Button type="submit" disabled={sending || !draft.trim()}>
                    {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send
                  </Button>
                </form>
              ) : (
                <p className="border-t border-line p-4 text-sm text-muted">
                  More than 24 hours have passed since their last message, so WhatsApp does not allow a reply until they write again.
                </p>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
