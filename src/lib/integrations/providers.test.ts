import { describe, expect, it } from "vitest";
import { mapApolloPerson } from "./apollo";
import { cleanDomain, mapHunterEmail } from "./hunter";
import { maskSecretHint } from "./catalog";
import { buildChromeExtensionFiles, createZipBuffer } from "./clipper";

describe("integrations providers", () => {
  it("maps Apollo person using direct phone only and keeps switchboard separately", () => {
    const withDirect = mapApolloPerson({
      id: "ap_123",
      first_name: "Ada",
      last_name: "Lovelace",
      email: "email_not_unlocked@domain.com",
      title: "VP Operations",
      linkedin_url: "https://linkedin.com/in/ada",
      city: "London",
      country: "United Kingdom",
      phone_numbers: [{ sanitized_number: "+447700900123" }],
      organization: {
        name: "Analytical Engines",
        primary_domain: "engines.co.uk",
        sanitized_phone: "+442079460000",
      },
    });

    expect(withDirect.externalId).toBe("ap_123");
    expect(withDirect.fullName).toBe("Ada Lovelace");
    expect(withDirect.email).toBeNull();
    expect(withDirect.phone).toBe("+447700900123");
    expect(withDirect.companyPhone).toBe("+442079460000");
    expect(withDirect.company).toBe("Analytical Engines");
    expect(withDirect.website).toBe("https://engines.co.uk");

    // Without a direct number, do NOT promote the company switchboard to phone
    const switchboardOnly = mapApolloPerson({
      id: "ap_124",
      first_name: "Charles",
      last_name: "Babbage",
      email: "charles@engines.co.uk",
      organization: {
        name: "Analytical Engines",
        sanitized_phone: "+442079460000",
      },
    });
    expect(switchboardOnly.phone).toBeNull();
    expect(switchboardOnly.companyPhone).toBe("+442079460000");
  });

  it("cleans domains and maps Hunter.io contacts", () => {
    expect(cleanDomain("https://www.Acme.co.uk/about?ref=1")).toBe("acme.co.uk");
    const mapped = mapHunterEmail(
      {
        value: "ceo@acme.co.uk",
        first_name: "Grace",
        last_name: "Hopper",
        position: "CEO",
        phone_number: "+44 7700 900111",
        linkedin: "https://linkedin.com/in/grace",
      },
      "Acme Ltd",
      "acme.co.uk",
      "GB",
    );
    expect(mapped.fullName).toBe("Grace Hopper");
    expect(mapped.email).toBe("ceo@acme.co.uk");
    expect(mapped.phone).toBe("+44 7700 900111");
    expect(mapped.company).toBe("Acme Ltd");
    expect(mapped.website).toBe("https://acme.co.uk");
    expect(mapped.source).toBe("hunter");
  });

  it("masks secret hints safely", () => {
    expect(maskSecretHint("short")).toBe("••••");
    expect(maskSecretHint("ap_live_1234567890abcd")).toBe("ap_l••••abcd");
  });

  it("generates a valid Manifest V3 Chrome extension ZIP with explicit consent check", () => {
    const files = buildChromeExtensionFiles("https://app.leadcallient.com");
    const manifestFile = files.find((f) => f.name === "manifest.json");
    const popupJs = files.find((f) => f.name === "popup.js");
    expect(manifestFile).toBeDefined();
    expect(popupJs?.content).toContain("consentChecked");

    const manifest = JSON.parse(manifestFile!.content) as { manifest_version: number; host_permissions: string[] };
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.host_permissions).toContain("https://app.leadcallient.com/*");

    const zip = createZipBuffer(files);
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);
    const eocdOffset = zip.length - 22;
    expect(zip[eocdOffset]).toBe(0x50);
    expect(zip[eocdOffset + 1]).toBe(0x4b);
    expect(zip[eocdOffset + 2]).toBe(0x05);
    expect(zip[eocdOffset + 3]).toBe(0x06);
  });
});
