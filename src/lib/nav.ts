import type { RealEnums } from "@/lib/supabase/real-types";

export type AppRole = RealEnums<"app_role">;

// Icon names only (strings, not component references) — this array is
// built server-side in the (app) layout and passed as a prop into Client
// Components (Sidebar via AppChrome). React Server Components can't
// serialize a raw function/component reference across that boundary, only
// plain data — so the actual lucide-react component lookup happens
// client-side in Sidebar via ICON_MAP, keyed by this string.
export type NavIconName =
  | "Activity"
  | "BarChart3"
  | "Users"
  | "Megaphone"
  | "CalendarCheck"
  | "ShieldCheck"
  | "Database"
  | "Lock"
  | "Headset"
  | "Building2"
  | "PlugZap"
  | "CreditCard"
  | "Settings"
  | "Radar"
  | "Plug"
  | "Inbox"
  | "Video"
  | "Upload"
  | "ClipboardList"
  | "MessageCircle";

export type NavGroup = "Calling" | "Leads & Campaigns" | "Team" | "System";

export interface NavItem {
  href: string;
  label: string;
  icon: NavIconName;
  roles: AppRole[];
  group?: NavGroup;
  // Kept in Ctrl+K command palette while hidden from the sidebar rail.
  hideInSidebar?: boolean;
}

const MANAGERS: AppRole[] = ["super_admin", "ops_manager"];
// Managers plus the Data-only role: the data screens.
const DATA: AppRole[] = [...MANAGERS, "data_manager"];
const MANAGERS_AND_LEADS: AppRole[] = ["super_admin", "ops_manager", "team_lead"];

// Clean, focused sidebar navigation grouped by workflow.
// Secondary data tools (/admin/import, /admin/migrate, /admin/data) remain
// full routes accessible directly from the Leads toolbar and Ctrl+K palette.
export const NAV: NavItem[] = [
  // Calling
  { href: "/dial", label: "Dial workspace", icon: "Headset", roles: ["agent", "team_lead", "qa_analyst", ...MANAGERS], group: "Calling" },
  { href: "/callsheet", label: "Call sheet", icon: "ClipboardList", roles: ["agent", "team_lead", ...MANAGERS], group: "Calling" },
  { href: "/meetings", label: "Meetings", icon: "Video", roles: ["super_admin", "ops_manager", "team_lead", "agent"], group: "Calling" },
  { href: "/whatsapp", label: "WhatsApp", icon: "MessageCircle", roles: ["agent", ...MANAGERS_AND_LEADS], group: "Calling" },
  { href: "/live", label: "Live floor", icon: "Activity", roles: MANAGERS_AND_LEADS, group: "Calling" },

  // Leads & Campaigns
  { href: "/admin/campaigns", label: "Campaigns", icon: "Megaphone", roles: DATA, group: "Leads & Campaigns" },
  { href: "/admin/leads", label: "Leads", icon: "Inbox", roles: DATA, group: "Leads & Campaigns" },
  { href: "/admin/import", label: "Upload leads", icon: "Upload", roles: DATA, group: "Leads & Campaigns" },
  { href: "/admin/migrate", label: "Migrate from a CRM", icon: "PlugZap", roles: DATA, group: "Leads & Campaigns", hideInSidebar: true },
  { href: "/admin/data", label: "Data", icon: "Database", roles: DATA, group: "Leads & Campaigns", hideInSidebar: true },
  { href: "/admin/integrations", label: "Integrations", icon: "PlugZap", roles: DATA, group: "Leads & Campaigns" },
  { href: "/leadgen", label: "Lead gen", icon: "Radar", roles: ["lead_gen"], group: "Leads & Campaigns" },
  { href: "/leadgen/leads", label: "Lead inbox", icon: "Inbox", roles: ["lead_gen"], group: "Leads & Campaigns" },
  { href: "/leadgen/connectors", label: "Connectors", icon: "Plug", roles: ["lead_gen"], group: "Leads & Campaigns" },

  // Team & Quality
  { href: "/performance", label: "Performance", icon: "BarChart3", roles: ["agent", ...MANAGERS_AND_LEADS, "data_manager"], group: "Team" },
  { href: "/admin/people", label: "People", icon: "Users", roles: MANAGERS_AND_LEADS, group: "Team" },
  { href: "/admin/attendance", label: "Attendance", icon: "CalendarCheck", roles: MANAGERS_AND_LEADS, group: "Team" },
  { href: "/quality", label: "QA queue", icon: "ShieldCheck", roles: ["qa_analyst"], group: "Team" },
  { href: "/quality", label: "Quality", icon: "ShieldCheck", roles: MANAGERS, group: "Team" },
  { href: "/portal", label: "Reports", icon: "Building2", roles: ["client"], group: "Team" },
  { href: "/portal", label: "Client reports", icon: "Building2", roles: MANAGERS, group: "Team" },

  // System
  { href: "/admin/compliance", label: "Compliance", icon: "ShieldCheck", roles: MANAGERS, group: "System" },
  { href: "/admin/settings/branding", label: "Settings", icon: "Settings", roles: MANAGERS, group: "System" },
  { href: "/admin/security", label: "Security & audit", icon: "Lock", roles: ["super_admin"], group: "System" },
  { href: "/admin/billing", label: "Agents & billing", icon: "CreditCard", roles: ["super_admin"], group: "System" },
];

export function navFor(role: AppRole): NavItem[] {
  return NAV.filter((item) => item.roles.includes(role));
}

export function homeFor(role: AppRole): string {
  switch (role) {
    case "agent":
      return "/dial";
    case "client":
      return "/portal";
    case "lead_gen":
      return "/leadgen";
    case "qa_analyst":
      return "/quality";
    case "data_manager":
      return "/admin/leads";
    default:
      return "/live";
  }
}
