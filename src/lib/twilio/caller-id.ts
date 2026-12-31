// Which number a Twilio call shows. Pure (tested in caller-id.test.ts).

export interface OwnedNumber {
  phone_number: string;
  capabilities?: unknown;
}

export type CallerIdResult = { ok: true; callerId: string } | { ok: false; error: string };

export function canPlaceCalls(n: OwnedNumber): boolean {
  const c = n.capabilities;
  // Only a number Twilio says has no voice is ruled out.
  return !(c && typeof c === "object" && (c as Record<string, unknown>).voice === false);
}

// The campaign's caller ID wins, then the company default. Either way it must
// be one of the numbers synced from the company's own Twilio account.
export function resolveCallerId(input: {
  campaignCallerId: string | null | undefined;
  defaultCallerId: string | null | undefined;
  owned: OwnedNumber[];
}): CallerIdResult {
  const fromCampaign = input.campaignCallerId?.trim() || null;
  const callerId = fromCampaign ?? (input.defaultCallerId?.trim() || null);
  if (!callerId) return { ok: false, error: "No caller ID is set. Ask a manager to choose one in Settings > Twilio." };
  const match = input.owned.find((n) => n.phone_number === callerId);
  if (!match) {
    return {
      ok: false,
      error: fromCampaign
        ? `This campaign's caller ID (${callerId}) is not one of your Twilio numbers. Ask a manager to change it on the campaign, or to sync numbers in Settings > Twilio.`
        : `The default caller ID (${callerId}) is not one of your Twilio numbers. Ask a manager to choose another in Settings > Twilio.`,
    };
  }
  if (!canPlaceCalls(match)) return { ok: false, error: `The caller ID ${callerId} can't make voice calls. Ask a manager to choose another number.` };
  return { ok: true, callerId };
}
