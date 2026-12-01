import { NextResponse } from "next/server";
import { requireRealProfile } from "@/lib/auth/current-profile";
import { parseFilters } from "@/lib/pipeline/filters";
import { loadPipeline } from "@/lib/pipeline/load";
import { STAGE_LABEL } from "@/lib/pipeline/filters";

// CSV of exactly the leads the pipeline shows for the same filters, because it
// asks the same database function (pipeline_leads) the page does: the board,
// the table and this file can't disagree. Row-level security and the role's
// own visibility still decide what's included.
const ROLES = ["super_admin", "ops_manager", "team_lead", "agent", "lead_gen_caller", "data_manager"];
const PAGE = 1000;
const MAX_ROWS = 20_000;

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  // A cell that would start a spreadsheet formula gets a leading apostrophe;
  // phone numbers like +44 7700 900123 are left alone.
  const formula = /^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s().-]+$/.test(s);
  const out = (formula ? "'" : "") + s;
  return /[",\n\r]/.test(out) || formula ? `"${out.replace(/"/g, '""')}"` : out;
}

export async function GET(request: Request) {
  const profile = await requireRealProfile();
  if (!ROLES.includes(profile.role)) return new NextResponse("Not allowed", { status: 403 });
  const filters = parseFilters(new URL(request.url).searchParams);

  const header = ["Company", "Contact", "Phone", "Email", "Website", "Stage", "Last outcome", "Last contact (days ago)", "Next action", "Next action at", "Appointment", "Attempts", "Max attempts", "Agent", "Campaign"];
  const lines = [header.map(csvCell).join(",")];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
    const page = await loadPipeline(filters, { limit: PAGE, offset });
    if (page.error) return new NextResponse(page.error, { status: 500 });
    for (const c of page.cards) {
      lines.push(
        [
          c.company_name, c.contact_name, c.phone_e164, c.email, c.website, STAGE_LABEL[c.display_stage], c.last_outcome_label,
          c.days_since_contact, c.next_action === "none" ? "" : c.next_action, c.next_action_at, c.appointment_at,
          c.attempts, c.max_attempts, c.assigned_name, c.campaign_name,
        ]
          .map(csvCell)
          .join(","),
      );
    }
    if (page.cards.length < PAGE) break;
  }
  return new NextResponse(lines.join("\r\n") + "\r\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="pipeline-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
