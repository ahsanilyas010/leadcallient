"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { whatsappLinkForLead } from "@/lib/actions/whatsapp";

// Opens the lead's chat in the shared inbox when there is one, otherwise the
// agent's own WhatsApp.
export function WhatsappButton({ leadId, name }: { leadId: string; name: string }) {
  const [pending, start] = useTransition();

  function open() {
    if (!window.confirm(`Has ${name} agreed to hear from you on WhatsApp? Only message people who said yes.`)) return;
    // Opened now, filled in below: browsers block a tab opened after a wait.
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    start(async () => {
      const res = await whatsappLinkForLead(leadId).catch(() => ({ error: "Could not open WhatsApp. Try again.", url: undefined }));
      if (!res.url) {
        tab?.close();
        toast.error(res.error ?? "Could not open WhatsApp.");
        return;
      }
      if (tab) tab.location.href = new URL(res.url, window.location.origin).href;
      else window.location.href = res.url;
    });
  }

  return (
    <button type="button" className="lk" onClick={open} disabled={pending}>
      {pending ? "Opening..." : "WhatsApp"}
    </button>
  );
}
