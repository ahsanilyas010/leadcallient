-- Migration 130: choose the phone system per company (Zoom Phone or Twilio).
--
-- IMPORTANT: like migration 125, do NOT run `supabase db push` until the
-- migration ledger is reconciled. Apply this file directly in the SQL editor
-- after rehearsing it in a transaction. It is additive and safe to run twice.
-- Companion rollback file: supabase/migrations_undo/00000000000130_undo.sql
--
-- Until this runs the app behaves exactly as before: a missing
-- workspaces.phone_provider column is read as 'zoom' (src/lib/calling/provider.ts).
--
-- The Twilio tables, call columns and the private call-recordings bucket
-- already exist (migrations 42, 53, 54, 55, 59, 82, 88).

-- 1. The choice itself. Every existing and new company stays on Zoom.
alter table workspaces add column if not exists phone_provider text not null default 'zoom';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'workspaces_phone_provider_check' and conrelid = 'public.workspaces'::regclass
  ) then
    alter table workspaces add constraint workspaces_phone_provider_check check (phone_provider in ('zoom', 'twilio'));
  end if;
end;
$$;

-- 2. Tighten what a signed-in user can touch. Row level security already limits
-- both tables to the company's own managers and has no write policy; these
-- grants also hide the Vault secret ids (as zoom_credentials does) and take
-- away the write privileges Supabase hands out by default.
revoke all on twilio_credentials from anon, authenticated;
grant select (id, workspace_id, account_sid, api_key_sid, caller_id_default, status, verified_at, last_error, created_at, updated_at)
  on twilio_credentials to authenticated;
revoke all on twilio_numbers from anon, authenticated;
grant select on twilio_numbers to authenticated;
grant select, insert, update, delete on twilio_credentials, twilio_numbers to service_role;

-- 3. Disconnect: back to Zoom, and the secrets leave the Vault.
create or replace function clear_twilio_credentials(p_workspace_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update workspaces set phone_provider = 'zoom' where id = p_workspace_id and phone_provider <> 'zoom';
  delete from twilio_numbers where workspace_id = p_workspace_id;
  delete from twilio_credentials where workspace_id = p_workspace_id;
  delete from vault.secrets
  where name in ('twilio_auth_token_' || p_workspace_id, 'twilio_api_key_secret_' || p_workspace_id);
end;
$$;

revoke execute on function clear_twilio_credentials(uuid) from public, anon, authenticated;
grant execute on function clear_twilio_credentials(uuid) to service_role;

-- 4. The functions that read or write the secrets stay server-only. Migrations
-- 42, 53 and 55 already did this; repeated so it holds whatever ran since.
revoke execute on function set_twilio_credentials(uuid, text, text) from public, anon, authenticated;
revoke execute on function get_twilio_auth_token(uuid) from public, anon, authenticated;
revoke execute on function set_twilio_api_key(uuid, text, text) from public, anon, authenticated;
revoke execute on function get_twilio_api_key_secret(uuid) from public, anon, authenticated;

-- PostgREST has to notice the new column and function.
notify pgrst, 'reload schema';
