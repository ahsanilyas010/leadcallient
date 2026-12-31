import type { RealTables } from "@/lib/supabase/real-types";

type NameFields = Pick<RealTables<"leads">, "company_name" | "full_name" | "first_name" | "last_name" | "contact_name">;

export interface DialLeadName {
  // The big line above the phone number.
  title: string;
  // The line under it; null when the title already says everything.
  subline: string | null;
  // Who to name in a meeting topic: the person, else the company.
  meetingName: string | null;
}

// How the dial workspace names the lead on screen. Company first, then the
// person, the same order as the call sheet's cardTitle().
export function dialLeadName(lead: NameFields): DialLeadName {
  const company = lead.company_name?.trim() || null;
  const person =
    lead.full_name?.trim() ||
    [lead.first_name?.trim(), lead.last_name?.trim()].filter(Boolean).join(" ") ||
    lead.contact_name?.trim() ||
    null;

  if (company) return { title: company, subline: person === company ? null : person, meetingName: person ?? company };
  if (person) return { title: person, subline: "No company saved", meetingName: person };
  return { title: "No company or name saved", subline: null, meetingName: null };
}
