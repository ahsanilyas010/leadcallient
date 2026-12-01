// One place for phone-number handling shared by import, manual add and the
// dial buttons. (src/lib/phone.ts only maps campaign markets to country
// codes; it is kept as it is.)
//
// Rules:
//  * The number we DIAL and MATCH on is E.164 (leads.phone_e164).
//  * The number as it was typed or imported is kept untouched in
//    leads.phone_original, so what a client sent us is never altered.
//  * People see the readable international format, never raw E.164.
import { parsePhoneNumberFromString, parsePhoneNumberWithError, type CountryCode } from "libphonenumber-js/min";

export type PhoneParse = { ok: true; e164: string } | { ok: false; reason: string };

export function toE164(raw: string, region: string): PhoneParse {
  const v = (raw ?? "").trim();
  if (!v) return { ok: false, reason: "No phone number" };
  try {
    const p = parsePhoneNumberWithError(v, region as CountryCode);
    if (!p.isPossible()) return { ok: false, reason: `Not a possible phone number for ${region}` };
    return { ok: true, e164: p.number };
  } catch (e) {
    const code = e instanceof Error ? e.message : "";
    if (code === "TOO_SHORT") return { ok: false, reason: "Too short to be a phone number" };
    if (code === "TOO_LONG") return { ok: false, reason: "Too long to be a phone number" };
    if (code === "INVALID_COUNTRY") return { ok: false, reason: "Unknown country code" };
    return { ok: false, reason: "Not a valid phone number" };
  }
}

// "+442071838750" -> "+44 20 7183 8750". Falls back to the input untouched.
export function formatForDisplay(e164: string | null | undefined): string {
  if (!e164) return "";
  return parsePhoneNumberFromString(e164)?.formatInternational() ?? e164;
}

// What to store in leads.phone_original: the raw text, trimmed of surrounding
// whitespace only, capped so a pasted paragraph can't bloat the row.
export function originalPhone(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  return v ? v.slice(0, 60) : null;
}
