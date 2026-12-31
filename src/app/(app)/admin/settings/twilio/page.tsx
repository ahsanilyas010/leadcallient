import type { Metadata } from "next";
import { CheckCircle2, XCircle } from "lucide-react";
import { requireRole } from "@/lib/auth/current-profile";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { createRealClient } from "@/lib/supabase/real";
import { phoneChoiceAvailable, phoneProviderOf } from "@/lib/calling/provider";
import { canPlaceCalls } from "@/lib/twilio/caller-id";
import { fmtDateTime } from "@/lib/format";
import { CallerIdForm, ProviderForm, TwilioActions, TwilioSettingsForm } from "./twilio-settings-form";

export const metadata: Metadata = { title: "Twilio", robots: { index: false, follow: false } };

export default async function TwilioSettingsPage() {
  const profile = await requireRole(["super_admin", "ops_manager"]);
  const workspace = await getCurrentWorkspace();
  const ready = phoneChoiceAvailable(workspace);
  const supabase = await createRealClient();
  // Column list excludes the Vault secret ids: secrets are never readable here.
  const [{ data: cred }, { data: numbers }] = await Promise.all([
    supabase
      .from("twilio_credentials")
      .select("account_sid, status, verified_at, last_error, caller_id_default, api_key_sid")
      .eq("workspace_id", workspace.id)
      .maybeSingle(),
    supabase.from("twilio_numbers").select("phone_number, friendly_name, capabilities").eq("workspace_id", workspace.id).order("phone_number"),
  ]);
  const saved = Boolean(cred?.account_sid);
  const connected = saved && cred?.status === "connected";
  const usable = (numbers ?? []).filter(canPlaceCalls);
  const provider = phoneProviderOf(workspace);
  const canUseTwilio = connected && Boolean(cred?.api_key_sid) && Boolean(cred?.caller_id_default);

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-ink">Twilio</h1>
        <p className="mt-1 text-sm text-muted">
          Let your team call from the browser with your own Twilio account, instead of Zoom Phone. Twilio bills you directly for numbers and
          minutes.
        </p>
      </div>

      {!ready && (
        <div className="rounded-xl border border-gold/40 bg-gold-tint p-4 text-sm text-ink" role="status">
          <strong>Database update needed (migration 130).</strong> Twilio can be connected once it has been applied. Until then, calling
          works through Zoom Phone as before.
        </div>
      )}

      {ready && (
        <>
          <section className="space-y-4 rounded-2xl border border-line bg-white p-6 shadow-sm">
            <h2 className="text-sm font-semibold text-ink">1. Your Twilio account</h2>
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-canvas px-4 py-3 text-sm">
              {connected ? <CheckCircle2 className="h-4 w-4 text-brand-green-text" /> : <XCircle className="h-4 w-4 text-danger" />}
              <span className="font-medium text-ink">{connected ? "Connected" : "Not connected"}</span>
              {connected && cred?.verified_at && (
                <span className="text-muted">Last checked {fmtDateTime(cred.verified_at, profile.timezone)}</span>
              )}
              {cred?.last_error && <span className="text-danger">{cred.last_error}</span>}
            </div>
            {saved && (
              <>
                <div className="grid gap-1 text-xs text-muted">
                  <div>
                    Account SID: <span className="font-mono">{cred?.account_sid}</span>
                  </div>
                  <div>Auth Token: stored encrypted, never shown again.</div>
                </div>
                <TwilioActions />
              </>
            )}
            {saved ? (
              <details className="rounded-lg border border-line px-4 py-3">
                <summary className="disclosure text-sm font-medium text-ink">Enter a new Auth Token</summary>
                <div className="mt-3">
                  <TwilioSettingsForm accountSid={cred?.account_sid ?? ""} />
                </div>
              </details>
            ) : (
              <TwilioSettingsForm />
            )}
            <p className="text-xs text-muted">
              Both values are on the first page of the{" "}
              <a className="underline" href="https://console.twilio.com/" target="_blank" rel="noopener noreferrer">
                Twilio console
              </a>
              , under Account Info.
            </p>
          </section>

          <section className="space-y-3 rounded-2xl border border-line bg-white p-6 shadow-sm">
            <h2 className="text-sm font-semibold text-ink">2. Default caller ID</h2>
            <p className="text-sm text-muted">
              The number people see when you call. A campaign with its own caller ID uses that one instead, as long as it is also one of your
              Twilio numbers.
            </p>
            {usable.length > 0 ? (
              <CallerIdForm
                numbers={usable.map((n) => ({ value: n.phone_number, label: n.friendly_name && n.friendly_name !== n.phone_number ? `${n.phone_number} (${n.friendly_name})` : n.phone_number }))}
                current={cred?.caller_id_default ?? ""}
              />
            ) : (
              <p className="text-sm text-ink">
                {connected ? "No number that can make calls was found. Buy one in Twilio, then press Verify and sync." : "Connect your account first."}
              </p>
            )}
          </section>

          <section className="space-y-3 rounded-2xl border border-line bg-white p-6 shadow-sm">
            <h2 className="text-sm font-semibold text-ink">3. Which phone your team uses</h2>
            <p className="text-sm text-muted">This changes Dial and Call sheet for everyone. Switch when nobody is on a call.</p>
            <ProviderForm current={provider} canUseTwilio={canUseTwilio} />
          </section>

          <section className="space-y-2 rounded-2xl border border-line bg-white p-6 text-sm text-muted shadow-sm">
            <h2 className="text-sm font-semibold text-ink">Good to know</h2>
            <ul className="list-disc space-y-1 pl-5">
              <li>Agents allow the microphone once in their browser. A headset is best.</li>
              <li>Calls are recorded only on campaigns where recording is switched on. QA listens on the Quality screen.</li>
              <li>A Twilio trial account can only call numbers you have verified in Twilio.</li>
              <li>In Twilio, allow the countries you call under Voice &gt; Settings &gt; Geo permissions.</li>
              <li>People can&rsquo;t call you back here yet: incoming calls, transfers and voicemail are not part of this version.</li>
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
