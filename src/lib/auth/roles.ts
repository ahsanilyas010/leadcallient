import type { AppRole } from "@/lib/nav";

// Shared workspace permission role groups (mirroring Postgres RLS helpers).
export const DATA_ADMIN_ROLES: readonly AppRole[] = ["super_admin", "ops_manager", "data_manager"];
export const INTAKE_TOKEN_ROLES: readonly AppRole[] = ["super_admin", "ops_manager", "data_manager", "lead_gen"];
