import { describe, expect, it } from "vitest";
import { maskPhone, normalizeInbound, resolveCountry } from "./intake-normalize";

describe("inbound lead normalizer", () => {
  it("normalizes Clay / Apollo / Browser Clipper fields and keeps unknowns in custom", () => {
    const res = normalizeInbound({
      source: "clay",
      campaign_code: "UK-SALES",
      name: "Alan Turing",
      direct_phone: "+44 7700 900123",
      work_email: "alan@bletchley.org",
      organization: { name: "Bletchley Park" },
      title: "Lead Researcher",
      linkedin_url: "https://linkedin.com/in/alan",
      country: "United Kingdom",
      source_page: "https://linkedin.com/in/alan",
      consent: "true",
      consent_text: "B2B legitimate interest outreach.",
    });

    expect(res.fields.source).toBe("clay");
    expect(res.fields.campaign).toBe("UK-SALES");
    expect(res.fields.first_name).toBe("Alan");
    expect(res.fields.last_name).toBe("Turing");
    expect(res.fields.phone).toBe("+44 7700 900123");
    expect(res.fields.email).toBe("alan@bletchley.org");
    expect(res.fields.company_name).toBe("Bletchley Park");
    expect(res.fields.job_title).toBe("Lead Researcher");
    expect(res.fields.consent).toBe(true);
    expect(res.custom.source_page).toBe("https://linkedin.com/in/alan");
    expect(resolveCountry(res.fields.country)).toBe("GB");
    expect(maskPhone(res.fields.phone)).toBe("***0123");
  });
});
