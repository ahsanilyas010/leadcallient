"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Search } from "lucide-react";
import {
  importProviderContactsAction,
  searchApolloContactsAction,
  searchHunterContactsAction,
} from "@/lib/actions/integrations";
import type { ApiKeyProvider, ProviderContact } from "@/lib/integrations/catalog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const selectCls =
  "h-9 w-full rounded-md border border-line bg-white px-2.5 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-brand-blue";

export function ProviderPullDialog({
  provider,
  open,
  onOpenChange,
  campaigns,
  defaultCampaignId,
}: {
  provider: ApiKeyProvider;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaigns: { id: string; name: string; code: string | null }[];
  defaultCampaignId: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [campaignId, setCampaignId] = useState(defaultCampaignId);
  const [titles, setTitles] = useState("");
  const [domains, setDomains] = useState("");
  const [locations, setLocations] = useState("");
  const [keywords, setKeywords] = useState("");
  const [hunterDomain, setHunterDomain] = useState("");
  const [contacts, setContacts] = useState<ProviderContact[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [total, setTotal] = useState<number | null>(null);
  const [enrichApollo, setEnrichApollo] = useState(true);

  useEffect(() => {
    if (defaultCampaignId && !campaignId) setCampaignId(defaultCampaignId);
  }, [defaultCampaignId, campaignId]);

  function runSearch(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      if (provider === "apollo") {
        const res = await searchApolloContactsAction({ titles, domains, locations, keywords });
        if (res.error) {
          toast.error(res.error);
          return;
        }
        const list = res.contacts ?? [];
        setContacts(list);
        setSelected(new Set(list.map((c) => c.externalId)));
        setTotal(res.total ?? list.length);
      } else {
        const res = await searchHunterContactsAction({ domain: hunterDomain });
        if (res.error) {
          toast.error(res.error);
          return;
        }
        const list = res.contacts ?? [];
        setContacts(list);
        setSelected(new Set(list.map((c) => c.externalId)));
        setTotal(res.total ?? list.length);
      }
    });
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function importSelected() {
    if (!campaignId) {
      toast.error("Choose a target campaign first.");
      return;
    }
    const chosen = contacts.filter((c) => selected.has(c.externalId));
    if (chosen.length === 0) {
      toast.error("Select at least one contact.");
      return;
    }
    startTransition(async () => {
      const res = await importProviderContactsAction({
        provider,
        campaignId,
        contacts: chosen,
        enrichApollo: provider === "apollo" ? enrichApollo : undefined,
      });
      if (res.error) {
        toast.error(res.error);
        return;
      }
      const parts: string[] = [];
      if (res.importedLeads) parts.push(`${res.importedLeads} lead${res.importedLeads === 1 ? "" : "s"} added`);
      if (res.savedContacts) parts.push(`${res.savedContacts} email-only contact${res.savedContacts === 1 ? "" : "s"} saved`);
      if (res.duplicates) parts.push(`${res.duplicates} duplicate skipped`);
      if (res.suppressed) parts.push(`${res.suppressed} suppressed skipped`);
      if (res.invalid) parts.push(`${res.invalid} skipped (no email or phone)`);
      if (res.enrichmentFailed) parts.push(`${res.enrichmentFailed} enrichment failed`);
      toast.success(parts.length > 0 ? parts.join(" · ") : "Import finished.");
      router.refresh();
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {provider === "apollo" ? "Search & Pull from Apollo.io (Names & Emails)" : "Domain Search via Hunter.io"}
          </DialogTitle>
          <DialogDescription>
            {provider === "apollo"
              ? "Apollo's synchronous API unlocks full names and verified emails (not direct phone numbers). Contacts land under Contacts awaiting phone; rows with neither an email nor a phone are skipped."
              : "Contacts with direct phone numbers import as leads; email-only contacts save under Contacts awaiting phone. Sourced records are stored under legitimate interest."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={runSearch} className="space-y-3">
          {provider === "apollo" ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <Label htmlFor="ap-titles" className="text-xs">Job titles (comma-separated)</Label>
                <Input id="ap-titles" value={titles} onChange={(e) => setTitles(e.target.value)} placeholder="CEO, Operations Director" />
              </div>
              <div>
                <Label htmlFor="ap-domains" className="text-xs">Company domains (comma-separated)</Label>
                <Input id="ap-domains" value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="acme.com, contoso.co.uk" />
              </div>
              <div>
                <Label htmlFor="ap-loc" className="text-xs">Locations (comma-separated)</Label>
                <Input id="ap-loc" value={locations} onChange={(e) => setLocations(e.target.value)} placeholder="United Kingdom, London" />
              </div>
              <div>
                <Label htmlFor="ap-kw" className="text-xs">Keywords</Label>
                <Input id="ap-kw" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="construction, solar" />
              </div>
            </div>
          ) : (
            <Input
              value={hunterDomain}
              onChange={(e) => setHunterDomain(e.target.value)}
              placeholder="Enter company domain, e.g. stripe.com"
              required
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />} Search
            </Button>
            {total !== null && (
              <span className="text-xs text-muted">
                Showing {contacts.length} of {total.toLocaleString()} matches
              </span>
            )}
          </div>
        </form>

        {contacts.length > 0 && (
          <div className="space-y-3 border-t border-line pt-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div className="min-w-[220px] flex-1">
                <Label htmlFor="pull-camp" className="text-xs">Import into campaign</Label>
                <select
                  id="pull-camp"
                  className={selectCls}
                  value={campaignId}
                  onChange={(e) => setCampaignId(e.target.value)}
                >
                  <option value="">Choose a campaign...</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <Button size="sm" onClick={importSelected} disabled={pending || selected.size === 0 || !campaignId}>
                {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Import {selected.size} selected
              </Button>
            </div>
            {provider === "apollo" && (
              <label className="flex items-start gap-2 rounded-md border border-line bg-canvas px-3 py-2 text-xs text-muted">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={enrichApollo}
                  onChange={(e) => setEnrichApollo(e.target.checked)}
                />
                <span>
                  <strong className="text-ink">Enrich selected contacts via Apollo</strong> (up to 25 per import, uses
                  Apollo credits). Unlocks full names and verified emails (Apollo does not return phone numbers
                  synchronously; un-enriched rows without an email are skipped).
                </span>
              </label>
            )}

            <div className="max-h-72 overflow-auto rounded-md border border-line">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-line bg-canvas text-left text-muted">
                    <th className="w-8 px-2 py-1.5">
                      <input
                        type="checkbox"
                        checked={selected.size === contacts.length}
                        onChange={(e) =>
                          setSelected(e.target.checked ? new Set(contacts.map((c) => c.externalId)) : new Set())
                        }
                      />
                    </th>
                    <th className="px-2 py-1.5 font-medium">Name</th>
                    <th className="px-2 py-1.5 font-medium">Title / Company</th>
                    <th className="px-2 py-1.5 font-medium">Direct Phone</th>
                    <th className="px-2 py-1.5 font-medium">Email</th>
                  </tr>
                </thead>
                <tbody>
                  {contacts.map((c) => (
                    <tr key={c.externalId} className="border-b border-line last:border-0">
                      <td className="px-2 py-1.5">
                        <input
                          type="checkbox"
                          checked={selected.has(c.externalId)}
                          onChange={() => toggleOne(c.externalId)}
                        />
                      </td>
                      <td className="px-2 py-1.5 font-medium text-ink">{c.fullName ?? "—"}</td>
                      <td className="px-2 py-1.5 text-muted">
                        {[c.title, c.company].filter(Boolean).join(" · ") || "—"}
                      </td>
                      <td className="px-2 py-1.5 tabular text-ink">
                        {c.phone ?? <span className="text-muted">No direct phone</span>}
                      </td>
                      <td className="px-2 py-1.5 text-muted">{c.email ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
