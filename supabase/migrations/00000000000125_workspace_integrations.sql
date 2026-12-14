-- Migration 125: Vault-backed workspace_integrations + data_manager token RLS.
--
-- IMPORTANT: Migrations 120-123 were applied out-of-band on production.
-- Do NOT run `supabase db push` until the migration ledger is reconciled.
-- Apply this file directly in the SQL editor after rehearsing in a transaction.
-- Companion rollback file: supabase/migrations_undo/00000000000125_undo.sql

create table if not exists workspace_integrations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  provider text not null check (provider in ('apollo', 'hunter', 'clay', 'browser_clipper', 'webhook')),
  status text not null default 'disconnected' check (status in ('disconnected', 'connected', 'error')),
  secret_id uuid,
  secret_hint text,
  config jsonb not null default '{}'::jsonb,
  verified_at timestamptz,
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider)
);

drop trigger if exists workspace_integrations_set_updated_at on workspace_integrations;
create trigger workspace_integrations_set_updated_at
  before update on workspace_integrations
  for each row execute function set_updated_at();

alter table workspace_integrations enable row level security;

drop policy if exists workspace_integrations_select on workspace_integrations;
create policy workspace_integrations_select on workspace_integrations for select using (
  workspace_id = auth_workspace_id() and is_data_admin()
);

-- Column-level grant: authenticated users can read connection metadata and
-- non-secret config, never secret_id.
revoke all on workspace_integrations from anon, authenticated;
grant select (id, workspace_id, provider, status, secret_hint, config, verified_at, last_synced_at, last_error, created_at, updated_at)
  on workspace_integrations to authenticated;

-- Allow data_manager to manage workspace webhook tokens alongside managers
-- (matches /admin/integrations access and src/lib/actions/intake.ts).
drop policy if exists lead_intake_tokens_data_manager on lead_intake_tokens;
create policy lead_intake_tokens_data_manager on lead_intake_tokens for all using (
  workspace_id = auth_workspace_id() and is_data_manager()
) with check (
  workspace_id = auth_workspace_id() and is_data_manager()
);

-- Secret-bearing API key providers only (Apollo, Hunter).
create or replace function set_workspace_integration_secret(
  p_workspace_id uuid,
  p_provider text,
  p_secret text,
  p_secret_hint text,
  p_status text default 'connected',
  p_config jsonb default '{}'::jsonb,
  p_verified_at timestamptz default now(),
  p_last_error text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_secret_name text := 'integration_' || p_provider || '_' || p_workspace_id;
  v_secret_id uuid;
begin
  if p_provider not in ('apollo', 'hunter') then
    raise exception 'set_workspace_integration_secret only accepts API-key providers';
  end if;
  if p_secret is null or btrim(p_secret) = '' then
    raise exception 'API secret is required';
  end if;

  select id into v_secret_id from vault.secrets where name = v_secret_name;
  if v_secret_id is null then
    v_secret_id := vault.create_secret(p_secret, v_secret_name);
  else
    perform vault.update_secret(v_secret_id, p_secret);
  end if;

  insert into workspace_integrations (
    workspace_id, provider, status, secret_id, secret_hint, config, verified_at, last_error
  )
  values (
    p_workspace_id, p_provider, p_status, v_secret_id, p_secret_hint,
    coalesce(p_config, '{}'::jsonb), p_verified_at, p_last_error
  )
  on conflict (workspace_id, provider) do update
    set status = excluded.status,
        secret_id = excluded.secret_id,
        secret_hint = excluded.secret_hint,
        config = workspace_integrations.config || coalesce(excluded.config, '{}'::jsonb),
        verified_at = excluded.verified_at,
        last_error = excluded.last_error;
end;
$$;

-- Non-secret routing config only (Clay, Browser Clipper, Webhook).
-- Never touches secret_id and never marks API-key providers as connected.
create or replace function set_workspace_integration_config(
  p_workspace_id uuid,
  p_provider text,
  p_config jsonb
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_provider not in ('clay', 'browser_clipper', 'webhook') then
    raise exception 'set_workspace_integration_config only accepts push/browser providers';
  end if;

  insert into workspace_integrations (workspace_id, provider, status, config)
  values (p_workspace_id, p_provider, 'connected', coalesce(p_config, '{}'::jsonb))
  on conflict (workspace_id, provider) do update
    set config = workspace_integrations.config || coalesce(excluded.config, '{}'::jsonb);
end;
$$;

create or replace function get_workspace_integration_secret(
  p_workspace_id uuid,
  p_provider text
) returns text
language sql security definer set search_path = public as $$
  select ds.decrypted_secret
  from workspace_integrations wi
  join vault.decrypted_secrets ds on ds.id = wi.secret_id
  where wi.workspace_id = p_workspace_id and wi.provider = p_provider
$$;

create or replace function clear_workspace_integration(
  p_workspace_id uuid,
  p_provider text
) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from workspace_integrations where workspace_id = p_workspace_id and provider = p_provider;
  delete from vault.secrets where name = 'integration_' || p_provider || '_' || p_workspace_id;
end;
$$;

revoke execute on function set_workspace_integration_secret(uuid, text, text, text, text, jsonb, timestamptz, text) from public, anon, authenticated;
revoke execute on function set_workspace_integration_config(uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function get_workspace_integration_secret(uuid, text) from public, anon, authenticated;
revoke execute on function clear_workspace_integration(uuid, text) from public, anon, authenticated;
grant execute on function set_workspace_integration_secret(uuid, text, text, text, text, jsonb, timestamptz, text) to service_role;
grant execute on function set_workspace_integration_config(uuid, text, jsonb) to service_role;
grant execute on function get_workspace_integration_secret(uuid, text) to service_role;
grant execute on function clear_workspace_integration(uuid, text) to service_role;
