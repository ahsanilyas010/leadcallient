// Browser Lead Clipper:
// Downloadable Manifest V3 Chrome / Edge / Brave extension.
// Stores the workspace Bearer token strictly inside chrome.storage.local
// (never in host-page DOM or localStorage) and requires explicit per-lead
// consent confirmation before posting to POST /api/leads/inbound.

export interface ExtensionFile {
  name: string;
  content: string;
}

export function buildChromeExtensionFiles(origin: string): ExtensionFile[] {
  const cleanOrigin = origin.replace(/\/$/, "");

  const manifest = JSON.stringify(
    {
      manifest_version: 3,
      name: "LeadCallient Lead Clipper",
      version: "1.0.0",
      description: "Save business contacts from web pages you visit directly into LeadCallient.",
      permissions: ["activeTab", "scripting", "storage"],
      host_permissions: [`${cleanOrigin}/*`],
      action: {
        default_title: "Save to LeadCallient",
        default_popup: "popup.html",
      },
    },
    null,
    2,
  );

  const popupHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>LeadCallient Clipper</title>
  <style>
    body { width: 320px; margin: 0; padding: 14px; font: 13px/1.4 system-ui, -apple-system, sans-serif; color: #111827; background: #fff; }
    h1 { font-size: 14px; margin: 0 0 8px; }
    .sub { font-size: 11px; color: #6b7280; margin-bottom: 10px; }
    label { display: block; font-size: 11px; font-weight: 600; color: #374151; margin: 6px 0 2px; }
    input[type="text"], input[type="password"], input:not([type]) { width: 100%; box-sizing: border-box; padding: 7px 8px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 12px; }
    .check { display: flex; align-items: flex-start; gap: 6px; margin-top: 8px; font-size: 11px; font-weight: 400; color: #374151; }
    button { width: 100%; margin-top: 10px; padding: 9px; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font-weight: 600; cursor: pointer; }
    button:disabled { opacity: .6; cursor: default; }
    .msg { margin-top: 8px; font-size: 12px; min-height: 16px; }
    .ok { color: #15803d; }
    .err { color: #dc2626; }
    details { margin-top: 10px; border-top: 1px solid #e5e7eb; padding-top: 8px; }
    summary { cursor: pointer; font-size: 11px; color: #4b5563; font-weight: 600; }
  </style>
</head>
<body>
  <h1>LeadCallient Clipper</h1>
  <div class="sub">Auto-filled from the active tab. Review fields and confirm lawful basis before saving.</div>
  <label for="name">Full name</label>
  <input id="name" placeholder="Ada Lovelace" />
  <label for="phone">Phone</label>
  <input id="phone" placeholder="+44 7700 900123" />
  <label for="email">Email</label>
  <input id="email" placeholder="ada@company.com" />
  <label for="company">Company</label>
  <input id="company" placeholder="Acme Ltd" />
  <label for="title">Job title</label>
  <input id="title" placeholder="Operations Director" />
  <label for="consent">Consent / lawful basis text (required)</label>
  <input id="consent" placeholder="e.g. Opted-in contact / B2B enquiry" />
  <label class="check">
    <input id="consent_ok" type="checkbox" />
    <span>I confirm we have a valid basis / consent to contact this lead.</span>
  </label>
  <button id="save">Save to LeadCallient</button>
  <div id="msg" class="msg"></div>

  <details id="settings">
    <summary>Connection settings</summary>
    <label for="endpoint">LeadCallient URL</label>
    <input id="endpoint" value="${cleanOrigin}/api/leads/inbound" />
    <label for="token">Workspace token (lci_...)</label>
    <input id="token" type="password" placeholder="Paste from Admin -> Integrations" />
    <label for="campaign">Campaign code or ID (optional if default set)</label>
    <input id="campaign" placeholder="e.g. UK-SALES" />
  </details>
  <script src="popup.js"></script>
</body>
</html>`;

  const popupJs = `const DEFAULT_ENDPOINT = "${cleanOrigin}/api/leads/inbound";
const $ = (id) => document.getElementById(id);

let pageUrl = "";
let isLinkedIn = false;

async function init() {
  const saved = await chrome.storage.local.get(["endpoint", "token", "campaign", "consent"]);
  $("endpoint").value = saved.endpoint || DEFAULT_ENDPOINT;
  $("token").value = saved.token || "";
  $("campaign").value = saved.campaign || "";
  $("consent").value = saved.consent || "";
  if (!saved.token) $("settings").open = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id && tab.url && /^https?:/i.test(tab.url)) {
      pageUrl = tab.url;
      isLinkedIn = /linkedin\\.com\\/in\\//i.test(tab.url);
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const sel = window.getSelection ? window.getSelection().toString() : "";
          const body = (document.body && document.body.innerText ? document.body.innerText : "").slice(0, 14000);
          const text = sel + "\\n" + body;
          const email = (text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}/) || [""])[0];
          const phone = (text.match(/(?:\\+\\d{1,3}[\\s.-]?)?(?:\\(?\\d{2,4}\\)?[\\s.-]?)\\d{3,4}[\\s.-]?\\d{3,4}/) || [""])[0].trim();
          const h1 = (document.querySelector("h1")?.innerText || "").trim();
          const title = (document.title || "").replace(/\\s*[|\\-–].*$/, "").trim();
          return { email, phone, h1, title };
        },
      });
      if (result) {
        if (result.email) $("email").value = result.email;
        if (result.phone) $("phone").value = result.phone;
        if (isLinkedIn) $("name").value = result.h1 || result.title || "";
        else $("company").value = result.title || "";
      }
    }
  } catch {
    // Restricted browser tabs cannot be scripted; user can enter fields manually.
  }
}

$("save").addEventListener("click", async () => {
  const endpoint = $("endpoint").value.trim() || DEFAULT_ENDPOINT;
  const token = $("token").value.trim();
  const campaign = $("campaign").value.trim();
  const consent = $("consent").value.trim();
  const consentChecked = $("consent_ok").checked;
  const msg = $("msg");

  if (!token) {
    $("settings").open = true;
    msg.className = "msg err";
    msg.textContent = "Paste your LeadCallient token (lci_...) under Connection settings first.";
    return;
  }
  if (!consentChecked || consent.length < 5) {
    msg.className = "msg err";
    msg.textContent = "Enter the consent / lawful basis text (5+ chars) and tick the confirmation box.";
    return;
  }

  await chrome.storage.local.set({ endpoint, token, campaign, consent });
  $("save").disabled = true;
  msg.className = "msg";
  msg.textContent = "Saving...";

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token,
        "X-Lead-Source": "browser_clipper",
      },
      body: JSON.stringify({
        source: "browser_clipper",
        campaign_id: campaign || undefined,
        name: $("name").value.trim() || undefined,
        phone: $("phone").value.trim() || undefined,
        email: $("email").value.trim() || undefined,
        company: $("company").value.trim() || undefined,
        title: $("title").value.trim() || undefined,
        linkedin_url: isLinkedIn ? pageUrl : undefined,
        source_page: pageUrl || undefined,
        allow_unphoned: true,
        consent: true,
        consent_text: consent,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      msg.className = "msg ok";
      msg.textContent = data.kind === "unphoned_contact"
        ? "Saved as contact (needs phone later)."
        : "Saved to LeadCallient!";
      $("consent_ok").checked = false;
    } else {
      msg.className = "msg err";
      msg.textContent = data.error || ("HTTP " + res.status);
    }
  } catch {
    msg.className = "msg err";
    msg.textContent = "Network error reaching LeadCallient.";
  } finally {
    $("save").disabled = false;
  }
});

init();
`;

  const readme = `LeadCallient Browser Lead Clipper (Chrome / Edge / Brave)
===========================================================

1. Unzip this folder on your computer.
2. Open chrome://extensions (or edge://extensions).
3. Turn ON "Developer mode" (top right).
4. Click "Load unpacked" and select this unzipped folder.
5. Click the LeadCallient Clipper icon in your browser toolbar,
   open "Connection settings", and paste your Workspace token
   (generated in LeadCallient -> Integrations -> Workspace API Token).
6. Visit any business webpage and click the extension icon to save a contact
   directly into LeadCallient after confirming consent / lawful basis.
`;

  return [
    { name: "manifest.json", content: manifest },
    { name: "popup.html", content: popupHtml },
    { name: "popup.js", content: popupJs },
    { name: "README.txt", content: readme },
  ];
}

// Minimal store-mode PKZIP generator (zero third-party dependencies).
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function createZipBuffer(files: ExtensionFile[]): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const data = enc.encode(f.content);
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localParts.push(local, data);
    centralParts.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of [...localParts, ...centralParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}
