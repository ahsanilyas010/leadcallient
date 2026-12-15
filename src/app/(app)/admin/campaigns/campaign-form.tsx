"use client";

import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { COUNTRIES, NEW_CLIENT, TIMEZONES, VERTICALS, toTimeInput } from "@/lib/campaign-options";

export interface CampaignFormValues {
  name: string;
  code: string | null;
  client_id: string | null;
  country: string | null;
  audience: string;
  vertical: string | null;
  timezone: string;
  caller_id: string | null;
  calling_window_start: string | null;
  calling_window_end: string | null;
  max_attempts: number;
  cooling_off_hours: number;
  recording_enabled: boolean;
  disclosure_script: string | null;
  objection_notes: string | null;
  status?: string;
}

const NONE = "__none__";

const COUNTRY_DEFAULT_TZ: Record<string, string> = {
  GB: "Europe/London",
  US: "America/New_York",
  CA: "America/Toronto",
  IE: "Europe/Dublin",
  AU: "Australia/Sydney",
  PK: "Asia/Karachi",
  AE: "Asia/Dubai",
  IN: "Asia/Kolkata",
};

// A <Select> that posts its value under `name` via a hidden input, so the
// server action can read it from FormData like any other field.
function Field({
  id,
  label,
  name,
  value,
  onChange,
  options,
  placeholder,
  required,
  error,
}: {
  id: string;
  label: string;
  required?: boolean;
  error?: string | null;
  name: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>
        {label}
        {required && <span className="text-danger"> *</span>}
      </Label>
      <Select value={value || undefined} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
        <SelectTrigger
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className={error ? "border-danger ring-1 ring-danger" : undefined}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <input type="hidden" name={name} value={value} />
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function CampaignFormFields({
  idPrefix,
  clients,
  initial,
  showStatus,
  error,
  allowNewClient,
}: {
  idPrefix: string;
  allowNewClient?: boolean;
  clients: { id: string; name: string }[];
  initial?: CampaignFormValues;
  showStatus?: boolean;
  error?: string | null;
}) {
  const isNew = !initial;
  const clientError = error && /client/i.test(error) ? error : null;
  const countryError = error && /country/i.test(error) ? error : null;

  // Smart defaults for new campaigns: auto-select single client or open inline client creation if none exist.
  const defaultClientId =
    initial?.client_id ??
    (clients.length === 1 ? clients[0].id : clients.length === 0 && allowNewClient ? NEW_CLIENT : "");

  const [clientId, setClientId] = useState(defaultClientId);
  const [country, setCountry] = useState(initial?.country ?? "");
  const [audience, setAudience] = useState(initial?.audience ?? "B2B");
  const [vertical, setVertical] = useState(initial?.vertical ?? "");
  const [timezone, setTimezone] = useState(initial?.timezone ?? "UTC");
  const [callerId, setCallerId] = useState(initial?.caller_id ?? "");
  const [status, setStatus] = useState(initial?.status ?? "paused");

  // Remember last-used client and country on new campaigns to avoid repetitive picking.
  useEffect(() => {
    if (!isNew) return;
    try {
      const savedCountry = localStorage.getItem("lc_last_camp_country");
      if (!country && savedCountry) {
        setCountry(savedCountry);
        if (COUNTRY_DEFAULT_TZ[savedCountry]) setTimezone(COUNTRY_DEFAULT_TZ[savedCountry]);
      }
      const savedClient = localStorage.getItem("lc_last_camp_client");
      if (!clientId && savedClient && clients.some((c) => c.id === savedClient)) {
        setClientId(savedClient);
      }
    } catch {
      // ignore storage errors
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onCountryChange(next: string) {
    setCountry(next);
    if (isNew) setTimezone(COUNTRY_DEFAULT_TZ[next] ?? "UTC");
    try {
      if (next) localStorage.setItem("lc_last_camp_country", next);
    } catch {
      // ignore
    }
  }

  function onClientChange(next: string) {
    setClientId(next);
    try {
      if (next && next !== NEW_CLIENT) localStorage.setItem("lc_last_camp_client", next);
    } catch {
      // ignore
    }
  }

  const verticalOptions = [...VERTICALS];
  if (initial?.vertical && !verticalOptions.some((v) => v.value === initial.vertical)) {
    verticalOptions.push({ value: initial.vertical, label: initial.vertical });
  }
  const countryOptions = [...COUNTRIES];
  if (initial?.country && !countryOptions.some((c) => c.value === initial.country)) {
    countryOptions.push({ value: initial.country, label: initial.country });
  }
  const tzOptions = TIMEZONES.includes(timezone) ? TIMEZONES : [timezone, ...TIMEZONES];

  return (
    <div className="flex flex-col gap-3">
      {/* Core fields: name, country, timezone, client */}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${idPrefix}name`}>
          Campaign name<span className="text-danger"> *</span>
        </Label>
        <Input
          id={`${idPrefix}name`}
          name="name"
          defaultValue={initial?.name ?? ""}
          placeholder="UK Sales Outreach"
          required
          autoFocus={isNew}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          id={`${idPrefix}country`}
          label="Country"
          name="country"
          value={country}
          onChange={onCountryChange}
          options={countryOptions}
          placeholder="Select country"
          required
          error={countryError && !country ? countryError : null}
        />
        <div className="flex flex-col gap-1">
          <Field
            id={`${idPrefix}timezone`}
            label="Timezone"
            name="timezone"
            value={timezone}
            onChange={setTimezone}
            options={tzOptions.map((t) => ({ value: t, label: t }))}
          />
          {(country === "US" || country === "CA" || country === "AU") && (
            <p className="text-[11px] text-muted">Multi-timezone country — confirm the region timezone for calling hours.</p>
          )}
        </div>
      </div>

      <Field
        id={`${idPrefix}client`}
        label="Client"
        name="client_id"
        value={clientId}
        onChange={onClientChange}
        options={[
          ...clients.map((c) => ({ value: c.id, label: c.name })),
          ...(allowNewClient ? [{ value: NEW_CLIENT, label: "+ Create a new client..." }] : []),
        ]}
        placeholder={clients.length === 0 && allowNewClient ? "Create a new client" : "Select client"}
        required
        error={clientError && !clientId ? clientError : null}
      />

      {allowNewClient && clientId === NEW_CLIENT && (
        <div className="-mt-1 grid grid-cols-1 gap-3 rounded-lg border border-line bg-canvas p-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${idPrefix}new_client_name`}>
              New client name<span className="text-danger"> *</span>
            </Label>
            <Input id={`${idPrefix}new_client_name`} name="new_client_name" placeholder="Acme Ltd" maxLength={120} required />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${idPrefix}new_client_email`}>Contact email (optional)</Label>
            <Input id={`${idPrefix}new_client_email`} name="new_client_email" type="email" placeholder="contact@client.com" maxLength={200} />
          </div>
        </div>
      )}
      {clients.length === 0 && !allowNewClient && (
        <p className="-mt-2 text-[11px] text-warning">No clients yet. Add one on the Campaigns page first.</p>
      )}

      {isNew && (
        <label className="flex items-center gap-2 rounded-md border border-line bg-canvas px-3 py-2 text-xs text-ink">
          <input type="checkbox" name="start_live" className="h-3.5 w-3.5" />
          <span>
            <strong>Start Live immediately</strong> (ready for dialing as soon as leads &amp; agents are added)
          </span>
        </label>
      )}

      {showStatus && (
        <Field
          id={`${idPrefix}status`}
          label="Status"
          name="status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "active", label: "Active (dialable)" },
            { value: "paused", label: "Paused" },
            { value: "archived", label: "Archived" },
          ]}
        />
      )}

      {/* Optional advanced settings — collapsed by default when creating a campaign */}
      <details open={!isNew} className="rounded-lg border border-line bg-canvas/50">
        <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-ink">
          Advanced settings (optional: code, calling hours, attempts, script)
        </summary>
        <div className="flex flex-col gap-3 border-t border-line p-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${idPrefix}code`}>Code</Label>
              <Input id={`${idPrefix}code`} name="code" defaultValue={initial?.code ?? ""} placeholder="UK-SALES" mono />
            </div>
            <Field
              id={`${idPrefix}audience`}
              label="Audience"
              name="audience"
              value={audience}
              onChange={setAudience}
              options={[
                { value: "B2B", label: "B2B" },
                { value: "B2C", label: "B2C" },
              ]}
            />
            <Field
              id={`${idPrefix}vertical`}
              label="Vertical"
              name="vertical"
              value={vertical}
              onChange={setVertical}
              options={verticalOptions}
              placeholder="Optional"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${idPrefix}caller`}>Caller ID (optional)</Label>
            <Input
              id={`${idPrefix}caller`}
              name="caller_id"
              value={callerId}
              onChange={(e) => setCallerId(e.target.value)}
              placeholder="+14155550123"
              inputMode="tel"
              maxLength={32}
            />
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${idPrefix}ws`}>Window start</Label>
              <Input id={`${idPrefix}ws`} name="calling_window_start" type="time" defaultValue={toTimeInput(initial?.calling_window_start)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${idPrefix}we`}>Window end</Label>
              <Input id={`${idPrefix}we`} name="calling_window_end" type="time" defaultValue={toTimeInput(initial?.calling_window_end)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${idPrefix}max`}>Max attempts</Label>
              <Input id={`${idPrefix}max`} name="max_attempts" type="number" min={1} max={50} defaultValue={initial?.max_attempts ?? 6} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${idPrefix}cool`}>Cooling-off (h)</Label>
              <Input id={`${idPrefix}cool`} name="cooling_off_hours" type="number" min={0} max={720} defaultValue={initial?.cooling_off_hours ?? 24} />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${idPrefix}disc`}>Disclosure script</Label>
            <Textarea
              id={`${idPrefix}disc`}
              name="disclosure_script"
              rows={2}
              defaultValue={initial?.disclosure_script ?? ""}
              placeholder="Read at the start of each call (optional)."
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${idPrefix}obj`}>Objection notes</Label>
            <Textarea id={`${idPrefix}obj`} name="objection_notes" rows={2} defaultValue={initial?.objection_notes ?? ""} />
          </div>
        </div>
      </details>
    </div>
  );
}
