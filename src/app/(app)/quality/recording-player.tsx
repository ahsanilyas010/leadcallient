"use client";

import { useState } from "react";
import { getRecordingLink } from "@/lib/actions/recordings";
import { Button } from "@/components/ui/button";

// Asks for a short-lived link only when someone wants to listen.
export function RecordingPlayer({ callId }: { callId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function open() {
    setLoading(true);
    setError(null);
    try {
      const res = await getRecordingLink(callId);
      if (res.url) setUrl(res.url);
      else setError(res.error ?? "Could not open the recording.");
    } catch {
      setError("Could not open the recording. Try again.");
    }
    setLoading(false);
  }

  return (
    <div className="mt-3">
      {url ? (
        <audio
          controls
          autoPlay
          src={url}
          className="w-full"
          aria-label="Call recording"
          onError={() => {
            setUrl(null);
            setError("The link to this recording ran out. Open it again.");
          }}
        />
      ) : (
        <Button variant="secondary" onClick={open} disabled={loading}>
          {loading ? "Opening..." : "Listen to recording"}
        </Button>
      )}
      {error && (
        <p className="mt-1 text-xs text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
