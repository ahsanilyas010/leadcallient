"use client";

// The one phone interface the calling screens use. Both providers (Zoom Phone
// and Twilio) supply it, so Dial and Call sheet don't care which one is active.
import { createContext, useContext } from "react";
import type { PhoneProvider } from "@/lib/calling/provider";

// "sign-in" is Zoom only: the panel has loaded but has not reported ready,
// which in practice means Zoom is showing its own sign-in screen (or an admin
// step is missing; see setupHint).
export type PhoneStatus = "idle" | "loading" | "sign-in" | "ready" | "on-call" | "unavailable";

export type ActiveCallState = "dialing" | "ringing" | "connected" | "ended";
export type ActiveCallResult = "missed" | "rejected" | "ended" | "busy" | "failed" | "canceled";

export interface ActiveCall {
  callId: string | null;
  number: string;
  state: ActiveCallState;
  // Set once the call ends. Zoom reports missed | rejected | ended.
  result: ActiveCallResult | null;
}

export interface PhoneApi {
  provider: PhoneProvider;
  ready: boolean;
  status: PhoneStatus;
  // Zoom only. True once the panel has been mounted for ~15s without reporting
  // ready: the Zoom admin prerequisites probably aren't done.
  setupHint: boolean;
  // Why calls can't be made right now, in words for the agent (Twilio only).
  problem: string | null;
  activeCall: ActiveCall | null;
  // Checks the phone can take a call (microphone, connection). Run it before a
  // lead is claimed or a call is recorded.
  prepare: () => Promise<{ error?: string }>;
  makeCall: (number: string, callId?: string | null, callerId?: string | null, legSid?: string | null) => boolean;
  // Forgets the call on screen. Never hangs up.
  clearCall: () => void;
}

const DEFAULT: PhoneApi = {
  provider: "zoom",
  ready: false,
  status: "idle",
  setupHint: false,
  problem: null,
  activeCall: null,
  prepare: async () => ({}),
  makeCall: () => false,
  clearCall: () => {},
};

export const PhoneContext = createContext<PhoneApi>(DEFAULT);

export function usePhone(): PhoneApi {
  return useContext(PhoneContext);
}

export const PHONE_LABEL: Record<PhoneStatus, string> = {
  idle: "Starting...",
  loading: "Starting...",
  "sign-in": "Sign in required",
  ready: "Ready",
  "on-call": "On a call",
  unavailable: "Unavailable",
};

export const PHONE_COPY: Record<PhoneProvider, { name: string; dialing: string; controls: string; sheetHint: string; unavailable: string }> = {
  zoom: {
    name: "Zoom Phone",
    dialing: "Dialing in the Zoom panel...",
    controls: "Hold, mute and transfer are in the Zoom phone panel (bottom right). Then pick an outcome below.",
    sheetHint: "press a green bar to dial through Zoom",
    unavailable: "The Zoom Phone panel is unavailable, so calls cannot start yet. Open Integrations > Zoom for the setup checklist.",
  },
  twilio: {
    name: "Twilio",
    dialing: "Dialing...",
    controls: "Mute, keypad and hang up are in the phone bar (bottom right). Then pick an outcome below.",
    sheetHint: "press a green bar to call from this browser",
    unavailable: "The phone is not connected, so calls cannot start yet.",
  },
};

const RESULT_LABEL: Record<ActiveCallResult, string> = {
  missed: "No answer",
  rejected: "Call rejected",
  ended: "Call ended",
  busy: "Line busy",
  failed: "The call could not be connected",
  canceled: "Call canceled",
};

export function resultLabel(result: ActiveCallResult | null): string {
  return RESULT_LABEL[result ?? "ended"];
}
