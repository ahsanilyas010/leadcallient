import twilio from "twilio";
import { hookUrl } from "./webhook-url";

const { VoiceResponse } = twilio.twiml;

// What the agent's leg does once the browser picks up: dial the lead, report on
// the lead's leg, and record only when the campaign asks for it.
export function dialLeadTwiml(input: { callId: string; to: string; callerId: string; record: boolean }): string {
  const twiml = new VoiceResponse();
  const dial = twiml.dial({
    callerId: input.callerId,
    ...(input.record
      ? {
          record: "record-from-answer-dual" as const,
          recordingStatusCallback: hookUrl("recording", input.callId),
          recordingStatusCallbackMethod: "POST",
          recordingStatusCallbackEvent: ["completed" as const],
        }
      : {}),
  });
  dial.number(
    {
      statusCallback: hookUrl("lead-status", input.callId),
      statusCallbackMethod: "POST",
      statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
    },
    input.to,
  );
  return twiml.toString();
}

export function hangUpTwiml(message?: string): string {
  const twiml = new VoiceResponse();
  if (message) twiml.say(message);
  twiml.hangup();
  return twiml.toString();
}
