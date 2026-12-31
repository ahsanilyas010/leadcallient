"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import type { Call, Device } from "@twilio/voice-sdk";
import { Grid3x3, Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import { hangUpTwilioCall, settleTwilioCall } from "@/lib/actions/start-call";
import { createClient } from "@/lib/supabase/client";
import {
  PHONE_LABEL,
  PhoneContext,
  resultLabel,
  type ActiveCall,
  type ActiveCallResult,
  type PhoneApi,
  type PhoneStatus,
} from "@/components/phone/phone-context";

// The Twilio browser phone. One for the whole signed-in app (dial roles only)
// so a call survives page navigation.
//
// The server starts every call: it rings this browser, and we answer only the
// leg whose id startCall() just gave us. Nothing else is ever answered. What
// the LEAD's side is doing (ringing, answered, ended) comes from the call row,
// which Twilio's signed callbacks keep up to date.

const REFRESH_BEFORE_MS = 60_000;
const RETRY_TOKEN_MS = 30_000;
const REGISTER_TIMEOUT_MS = 12_000;
const HOLD_LEG_MS = 20_000; // a leg may ring before startCall() has returned its id
const LEG_TIMEOUT_MS = 30_000;
const POLL_MS = 1_500;
const SETTLE_AFTER_MS = 8_000;
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];

const MIC_BLOCKED = "Your microphone is blocked. Click the icon beside the web address, allow the microphone, then try again.";
const MIC_MISSING = "No microphone was found. Plug in a headset, then try again.";

const FINAL: Record<string, ActiveCallResult> = {
  completed: "ended",
  "no-answer": "missed",
  busy: "busy",
  failed: "failed",
  canceled: "canceled",
};

async function checkMicrophone(): Promise<string | null> {
  if (!navigator.mediaDevices?.getUserMedia) return "This browser can't make calls. Use an up-to-date Chrome, Edge, Firefox or Safari.";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    return null;
  } catch (e) {
    const name = (e as { name?: string }).name;
    if (name === "NotAllowedError" || name === "SecurityError") return MIC_BLOCKED;
    if (name === "NotFoundError") return MIC_MISSING;
    return "Your microphone could not be used. Close other apps that are using it, then try again.";
  }
}

async function fetchToken(): Promise<string> {
  let res: Response;
  try {
    res = await fetch("/api/twilio/token", { cache: "no-store" });
  } catch {
    throw new Error("No internet connection. Check it, then try again.");
  }
  const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!res.ok || !body.token) throw new Error(body.error ?? "The phone could not connect. Try again.");
  return body.token;
}

function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  return `${m}:${String(seconds % 60).padStart(2, "0")}`;
}

interface Tracked {
  callId: string;
  legSid: string;
}

export function TwilioPhoneProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The call in the bar. `detached` means the page has moved on from it (the
  // outcome was saved) while it may still be going on.
  const [line, setLine] = useState<ActiveCall | null>(null);
  const [detached, setDetached] = useState(false);
  const [muted, setMuted] = useState(false);
  const [keypad, setKeypad] = useState(false);
  const [answeredAt, setAnsweredAt] = useState<number | null>(null);
  const [seconds, setSeconds] = useState(0);

  const device = useRef<Device | null>(null);
  const connecting = useRef<Promise<void> | null>(null);
  const disposed = useRef(false);
  const tracked = useRef<Tracked | null>(null);
  const leg = useRef<Call | null>(null);
  const held = useRef(new Map<string, Call>());
  const liveRef = useRef(false);

  const live = line !== null && line.state !== "ended";
  liveRef.current = live;

  const finish = useCallback((callId: string, result: ActiveCallResult) => {
    if (tracked.current?.callId !== callId) return;
    setMuted(false);
    setKeypad(false);
    setLine((l) => (l && l.callId === callId ? { ...l, state: "ended", result } : l));
  }, []);

  const answer = useCallback(
    (call: Call, callId: string) => {
      leg.current = call;
      const over = () => {
        if (leg.current === call) leg.current = null;
        // The row says why; until it does, "ended" is true either way.
        setLine((l) => (l && l.callId === callId && l.state !== "ended" ? { ...l, state: "ended", result: null } : l));
        setMuted(false);
        setKeypad(false);
      };
      call.on("disconnect", over);
      call.on("cancel", over);
      call.on("mute", (on: boolean) => setMuted(on));
      call.on("error", (e: { code?: number }) => {
        if (e.code === 31401 || e.code === 31208) setProblem(MIC_BLOCKED);
        else setProblem("The call had a connection problem. If you can't hear each other, hang up and call again.");
      });
      call.accept();
    },
    [],
  );

  const onIncoming = useCallback(
    (call: Call) => {
      const sid = call.parameters.CallSid;
      if (!sid) return call.ignore();
      const t = tracked.current;
      if (t && t.legSid === sid && liveRef.current) {
        answer(call, t.callId);
        return;
      }
      if (liveRef.current) return call.ignore();
      // Perhaps the call we are starting right now: wait for its id. Never
      // answered unless makeCall() names it. Ignoring silences it here only,
      // so a call started in another tab isn't cut off.
      call.on("cancel", () => held.current.delete(sid));
      held.current.set(sid, call);
      setTimeout(() => {
        if (held.current.delete(sid)) call.ignore();
      }, HOLD_LEG_MS);
    },
    [answer],
  );

  const refreshToken = useCallback(async () => {
    try {
      const token = await fetchToken();
      device.current?.updateToken(token);
    } catch {
      if (!disposed.current) setTimeout(() => void refreshToken(), RETRY_TOKEN_MS);
    }
  }, []);

  // Connects (or reconnects) to Twilio. Safe to call at any time.
  const connect = useCallback((): Promise<void> => {
    if (device.current?.state === "registered") return Promise.resolve();
    if (connecting.current) return connecting.current;
    const run = (async () => {
      const [token, { Device: TwilioDevice }] = await Promise.all([fetchToken(), import("@twilio/voice-sdk")]);
      if (disposed.current) return;
      let d = device.current;
      if (!d) {
        d = new TwilioDevice(token, {
          closeProtection: "You are on a call. Leaving this page will hang up.",
          tokenRefreshMs: REFRESH_BEFORE_MS,
          logLevel: "error",
        });
        d.audio?.incoming(false); // we answer by ourselves, so no ringtone
        d.on("registered", () => {
          setRegistered(true);
          setProblem(null);
        });
        d.on("unregistered", () => setRegistered(false));
        d.on("incoming", onIncoming);
        d.on("tokenWillExpire", () => void refreshToken());
        d.on("error", (e: { code?: number }) => {
          // Expired while the computer was asleep: get a new pass.
          if (e.code === 20104 || e.code === 31205) void refreshToken();
        });
        device.current = d;
      } else {
        d.updateToken(token);
      }
      const target = d;
      await new Promise<void>((resolve, reject) => {
        const failed = new Error("The phone could not connect to Twilio. Check your internet connection, then try again.");
        const timer = setTimeout(() => done(failed), REGISTER_TIMEOUT_MS);
        const ok = () => done();
        const bad = () => done(failed);
        function done(err?: Error) {
          clearTimeout(timer);
          target.off("registered", ok);
          target.off("error", bad);
          if (err) reject(err);
          else resolve();
        }
        target.on("registered", ok);
        target.on("error", bad);
        // "registering": the SDK is already reconnecting by itself.
        if (target.state === "unregistered") target.register().catch(bad);
        else if (target.state === "registered") ok();
      });
    })();
    connecting.current = run;
    const clear = () => {
      connecting.current = null;
    };
    run.then(clear, clear);
    return run;
  }, [onIncoming, refreshToken]);

  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      device.current?.destroy();
      device.current = null;
    };
  }, []);

  // Lazy: only once someone opens a calling screen.
  const calling = (pathname?.startsWith("/dial") || pathname?.startsWith("/callsheet")) ?? false;
  useEffect(() => {
    if (!calling || mounted) return;
    setMounted(true);
    connect().catch((e: Error) => setProblem(e.message));
  }, [calling, mounted, connect]);

  const prepare = useCallback(async (): Promise<{ error?: string }> => {
    if (liveRef.current) return { error: "You are still on a call. Hang up first." };
    setMounted(true);
    const mic = await checkMicrophone();
    if (mic) {
      setProblem(mic);
      return { error: mic };
    }
    try {
      await connect();
    } catch (e) {
      setProblem((e as Error).message);
      return { error: (e as Error).message };
    }
    setProblem(null);
    return {};
  }, [connect]);

  const makeCall = useCallback(
    // The third value (caller ID) is Zoom's: here the server has already set it.
    (...[number, callId = null, , legSid = null]: Parameters<PhoneApi["makeCall"]>) => {
      if (!callId || !legSid) return false;
      tracked.current = { callId, legSid };
      liveRef.current = true; // the leg may ring before the next render
      setDetached(false);
      setMuted(false);
      setKeypad(false);
      setAnsweredAt(null);
      setSeconds(0);
      setLine({ callId, number, state: "dialing", result: null });
      const waiting = held.current.get(legSid);
      if (waiting) {
        held.current.delete(legSid);
        answer(waiting, callId);
      }
      return true;
    },
    [answer],
  );

  const clearCall = useCallback(() => {
    if (liveRef.current) {
      setDetached(true);
      return;
    }
    tracked.current = null;
    setLine(null);
  }, []);

  const hangUp = useCallback(() => {
    const t = tracked.current;
    if (!t) return;
    if (leg.current) {
      leg.current.disconnect();
      return;
    }
    // It hasn't reached this browser yet: stop it at Twilio.
    finish(t.callId, "canceled");
    void hangUpTwilioCall(t.callId).catch(() => {});
  }, [finish]);

  // Follow the call row until it has a final result.
  const callId = line?.callId ?? null;
  const unresolved = line !== null && line.result === null;
  useEffect(() => {
    if (!callId || !unresolved) return;
    const supabase = createClient();
    const started = Date.now();
    let stop = false;
    let settled = false;
    let endedSince: number | null = null;
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      const { data } = await supabase.from("calls").select("status").eq("id", callId!).maybeSingle();
      if (stop) return;
      const result = data ? FINAL[data.status] : undefined;
      if (result) {
        finish(callId!, result);
        return;
      }
      const inBrowser = leg.current !== null;
      if (inBrowser && data?.status === "ringing") {
        setLine((l) => (l && l.callId === callId && l.state === "dialing" ? { ...l, state: "ringing" } : l));
      }
      if (inBrowser && data?.status === "in-progress") {
        setAnsweredAt((a) => a ?? Date.now());
        setLine((l) => (l && l.callId === callId && l.state !== "ended" ? { ...l, state: "connected" } : l));
      }
      if (!inBrowser) {
        endedSince ??= Date.now();
        const waited = Date.now() - endedSince;
        const neverCame = Date.now() - started > LEG_TIMEOUT_MS;
        const wasUp = endedRef.current;
        // The final callback seems lost: ask Twilio once, then stop waiting.
        if ((wasUp && waited > SETTLE_AFTER_MS) || neverCame) {
          if (settled) {
            finish(callId!, wasUp ? "ended" : "failed");
            return;
          }
          settled = true;
          await settleTwilioCall(callId!).catch(() => {});
          if (stop) return;
        }
      } else {
        endedSince = null;
      }
      timer = setTimeout(() => void poll().catch(retry), POLL_MS);
    }
    function retry() {
      if (!stop) timer = setTimeout(() => void poll().catch(retry), POLL_MS * 2);
    }
    void poll().catch(retry);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [callId, unresolved, finish]);

  // Whether this call's browser side has already been and gone.
  const endedRef = useRef(false);
  endedRef.current = line?.state === "ended";

  useEffect(() => {
    if (!live || answeredAt === null) return;
    const tick = () => setSeconds(Math.floor((Date.now() - answeredAt) / 1000));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [live, answeredAt]);

  // Tell the page shell to keep room for the bar (see globals.css).
  const dock = !mounted ? null : keypad ? "keypad" : problem ? "tall" : "bar";
  useEffect(() => {
    if (!dock) return;
    document.documentElement.dataset.zpDock = dock;
    return () => {
      delete document.documentElement.dataset.zpDock;
    };
  }, [dock]);

  const status: PhoneStatus = live ? "on-call" : registered ? "ready" : !mounted ? "idle" : problem ? "unavailable" : "loading";
  const activeCall = detached ? null : line;

  const value = useMemo<PhoneApi>(
    () => ({ provider: "twilio", ready: registered, status, setupHint: false, problem, activeCall, prepare, makeCall, clearCall }),
    [registered, status, problem, activeCall, prepare, makeCall, clearCall],
  );

  const connected = line?.state === "connected";
  const statusText = !line
    ? PHONE_LABEL[status]
    : line.state === "dialing"
      ? "Dialing..."
      : line.state === "ringing"
        ? "Ringing..."
        : line.state === "connected"
          ? "Connected"
          : resultLabel(line.result);
  const control = "flex h-9 w-9 items-center justify-center rounded-full border border-line text-ink transition hover:bg-canvas disabled:opacity-40";

  return (
    <PhoneContext.Provider value={value}>
      {children}
      {mounted && (
        <section
          aria-label="Phone"
          className="fixed bottom-4 right-4 z-[55] w-[350px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-line bg-white shadow-2xl"
          data-testid="twilio-phone-bar"
        >
          {problem && (
            <div className="flex items-start gap-2 bg-danger-tint px-3 py-2 text-xs text-danger" role="alert">
              <span className="flex-1">{problem}</span>
              {!live && (
                <button type="button" className="shrink-0 font-semibold underline" onClick={() => void prepare()}>
                  Try again
                </button>
              )}
            </div>
          )}
          {keypad && live && (
            <div className="grid grid-cols-3 gap-2 border-b border-line p-3" role="group" aria-label="Keypad">
              {KEYS.map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-label={k === "*" ? "Star" : k === "#" ? "Hash" : k}
                  className="h-10 rounded-lg border border-line text-base font-medium text-ink hover:bg-canvas"
                  onClick={() => leg.current?.sendDigits(k)}
                >
                  {k}
                </button>
              ))}
            </div>
          )}
          <div className="flex h-14 items-center gap-2 px-3">
            <Phone className={`h-4 w-4 shrink-0 ${status === "unavailable" ? "text-danger" : registered ? "text-brand-green-text" : "text-muted"}`} />
            <div className="min-w-0 flex-1 text-xs">
              <div className="font-semibold text-ink" role="status">
                {statusText}
                {line && answeredAt !== null && <span className="ml-1.5 font-mono font-normal text-muted">{clock(seconds)}</span>}
              </div>
              {line && <div className="truncate font-mono text-muted">{line.number}</div>}
            </div>
            {live && (
              <>
                <button
                  type="button"
                  className={control}
                  aria-pressed={muted}
                  aria-label={muted ? "Unmute" : "Mute"}
                  title={muted ? "Unmute" : "Mute"}
                  onClick={() => leg.current?.mute(!muted)}
                >
                  {muted ? <MicOff className="h-4 w-4 text-danger" /> : <Mic className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  className={control}
                  aria-expanded={keypad}
                  aria-label="Keypad"
                  title="Keypad"
                  disabled={!connected}
                  onClick={() => setKeypad((k) => !k)}
                >
                  <Grid3x3 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-danger text-white transition hover:opacity-90"
                  aria-label="Hang up"
                  title="Hang up"
                  onClick={hangUp}
                >
                  <PhoneOff className="h-4 w-4" />
                </button>
              </>
            )}
          </div>
        </section>
      )}
    </PhoneContext.Provider>
  );
}
