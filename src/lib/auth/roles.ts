import type { AppRole } from "@/lib/nav";

// Single source of truth for workspace permission role groups across
// server actions and route handlers (mirroring Postgres RLS helpers).
export const MANAGER_ROLES: readonly AppRole[] = ["super_admin", "ops_manager"];
export const DATA_ADMIN_ROLES: readonly AppRole[] = ["super_admin", "ops_manager", "data_manager"];
export const INTAKE_TOKEN_ROLES: readonly AppRole[] = ["super_admin", "ops_manager", "data_manager", "lead_gen"];
export const STAFF_DIALING_ROLES: readonly AppRole[] = ["super_admin", "ops_manager", "team_lead", "agent", "qa_analyst"];
