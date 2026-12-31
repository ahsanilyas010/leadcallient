-- Migration 126: per-company API keys for the LeadCallient MCP server
-- (read-only in this release).
--
-- IMPORTANT: Migrations 120-123 were applied out-of-band on production.
-- Do NOT run `supabase db push` until the migration ledger is reconciled.
-- Apply this file on its own, after rehearsing it in a rolled-back transaction,
-- and only with the owner's go-ahead.
-- Companion rollback file: supabase/migrations_undo/00000000000126_undo.sql
--
-- Only the SHA-256 hash of a key is stored. The plaintext is shown once, when
-- a manager creates it. Keys are created, revoked and looked up only by the
-- server with the service role, after its own role checks; signed-in managers
-- can list their company's keys but never read key_hash.

create table if not exists api_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  key_prefix text not null,
  -- 'read' only for now. Write scopes come in a later migration.
  scopes text[] not null default array['read']::text[] check (scopes <@ array['read']::text[] and cardinality(scopes) > 0),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null
);

create index if not exists api_keys_workspace_idx on api_keys (workspace_id, created_at desc);

alter table api_keys enable row level security;

drop policy if exists api_keys_select on api_keys;
create policy api_keys_select on api_keys for select using (
  workspace_id = auth_workspace_id() and is_workspace_manager()
);

-- No insert/update/delete policies: writes go through the service role only.
revoke all on api_keys from anon, authenticated;
grant select (id, workspace_id, name, key_prefix, scopes, created_by, created_at, last_used_at, revoked_at, revoked_by)
  on api_keys to authenticated;
