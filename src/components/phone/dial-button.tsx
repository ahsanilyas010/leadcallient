"use client";

import { useState } from "react";
import { Phone } from "lucide-react";
import { usePhone } from "@/components/zoom-phone/zoom-phone-provider";
import { claimLeadForCall } from "@/lib/actions/callsheet";
import { startCall } from "@/lib/actions/zoom-calls";
import { formatForDisplay } from "@/lib/phone-format";

// A phone number that dials. One click: claim the lead (the same compliance
// gate as the dial queue: suppression, calling window, attempt limit...),
// start the call record, then hand the number to the embedded Zoom dial pad.
//
// It never alters the number: the stored E.164 is what is dialled, and only
// the readable form is shown. For people who can't dial (no phone provider),
// it renders the number as plain text.
export function DialButton({
  leadId,
  phone,
  blockedReason,
  className = "",
}: {
  leadId: string;
  phone: string | null | undefined;
  // When the parent already knows the lead can't be dialled, say why. The
  // server re-checks on click either way.
  blockedReason?: string | null;
  className?: string;
}) {
  const { available, status, activeCall, makeCall, clearCall } = usePhone();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!phone) return <span className="text-muted">-</span>;
  const shown = formatForDisplay(phone);
  if (!available) return <span className={`tabular ${className}`}>{shown}</span>;

  const callLive = activeCall !== null && activeCall.state !== "ended";
  const phoneDown = status === "unavailable";
  const reason =
    blockedReason ??
    (phoneDown ? "Zoom Phone isn't available. Ask your admin to check the phone connection." : null) ??
    (callLive ? "You're already on a call." : null) ??
    error;
  const disabled = busy || !!blockedReason || phoneDown || callLive;

  async function dial() {
    setError(null);
    setBusy(true);
    try {
      const claim = await claimLeadForCall(leadId);
      if (claim.error) {
        setError(claim.error);
        return;
      }
      const res = await startCall(leadId);
      if (res.error || !res.callId || !res.number) {
        setError(res.error ?? "Could not start the call.");
        return;
      }
      clearCall();
      makeCall(res.number, res.callId, res.callerId ?? null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col">
      <button
        type="button"
        onClick={dial}
        disabled={disabled}
        title={reason ?? `Call ${shown}`}
        aria-label={reason ? `Can't dial ${shown}: ${reason}` : `Call ${shown}`}
        className={`tabular inline-flex items-center gap-1.5 rounded px-1 text-left text-brand-blue hover:underline disabled:cursor-not-allowed disabled:text-muted disabled:no-underline ${className}`}
      >
        <Phone className="size-3.5 shrink-0" aria-hidden />
        {shown}
      </button>
      {error && !blockedReason && <span className="text-xs text-danger">{error}</span>}
    </span>
  );
}
