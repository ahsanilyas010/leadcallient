-- Migration 124: Fix auto_assign_campaign_leads() and screen_lead_batch().
--
-- IMPORTANT: Migrations 120-123 were applied out-of-band on production.
-- Do NOT run `supabase db push` until the migration ledger is reconciled.
-- Apply this file directly in the SQL editor after rehearsing in a transaction.
-- Companion rollback file: supabase/migrations_undo/00000000000124_undo.sql
--
-- Scope (independently reversible from migration 125 workspace_integrations):
--   1. auto_assign_campaign_leads(): respect optional screening
--      (coalesce(c.require_screening, w.require_screening)) and exclude trashed,
--      phoneless, or already-closed leads.
--   2. screen_lead_batch(): mark numbers on suppression_list as 'failed'
--      rather than 'passed', skip trashed/phoneless rows (matching screen_leads).

-- ===================================================================== 1
create or replace function auto_assign_campaign_leads(p_campaign_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid := auth_workspace_id();
  v_req_screen boolean;
  v_count int;
begin
  if not is_data_admin() then
    raise exception 'only a workspace manager can assign leads';
  end if;

  select coalesce(c.require_screening, w.require_screening)
    into v_req_screen
  from campaigns c
  join workspaces w on w.id = c.workspace_id
  where c.id = p_campaign_id and c.workspace_id = v_ws;

  if not found then
    raise exception 'campaign not found';
  end if;

  with roster as (
    select
      ca.user_id,
      row_number() over (order by ca.created_at, ca.user_id) as ord,
      greatest(
        ca.daily_target - (
          select count(*) from leads l
          where l.campaign_id = p_campaign_id
            and l.deleted_at is null
            and l.assigned_to = ca.user_id
            and l.status in ('assigned', 'contacted')
        ),
        0
      )::int as need
    from campaign_assignments ca
    join profiles p on p.id = ca.user_id and p.is_active
    where ca.campaign_id = p_campaign_id and ca.workspace_id = v_ws
  ),
  slots as (
    select r.user_id, r.ord, k
    from roster r, lateral generate_series(1, r.need) as k
  ),
  ranked_slots as (
    select user_id, row_number() over (order by k, ord) as rn from slots
  ),
  pool as (
    select l.id, row_number() over (order by l.created_at, l.id) as rn
    from leads l
    where l.campaign_id = p_campaign_id
      and l.workspace_id = v_ws
      and l.deleted_at is null
      and l.assigned_to is null
      and l.phone_e164 is not null and btrim(l.phone_e164) <> ''
      and l.status not in ('rejected', 'converted', 'qualified')
      and (not coalesce(v_req_screen, false) or (l.screening_status = 'passed' and l.screened_at is not null))
      and not exists (
        select 1 from suppression_list s where s.workspace_id = v_ws and s.phone_hash = l.phone_hash
      )
  ),
  picks as (
    select pool.id, ranked_slots.user_id
    from pool join ranked_slots using (rn)
  )
  update leads l
  set assigned_to = picks.user_id
  from picks
  where l.id = picks.id and l.assigned_to is null;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ===================================================================== 2
create or replace function screen_lead_batch(p_batch_id uuid, p_evidence_url text) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_workspace_id uuid := auth_workspace_id();
  v_count int;
begin
  if not is_data_admin() then
    raise exception 'only a workspace manager can screen a batch';
  end if;

  update leads l
  set screening_status = 'failed', screened_at = now()
  where l.batch_id = p_batch_id
    and l.workspace_id = v_workspace_id
    and l.deleted_at is null
    and l.screening_status = 'pending'
    and exists (
      select 1 from suppression_list s
      where s.workspace_id = v_workspace_id and s.phone_hash = l.phone_hash
    );

  update leads l
  set screening_status = 'passed', screened_at = now()
  where l.batch_id = p_batch_id
    and l.workspace_id = v_workspace_id
    and l.deleted_at is null
    and l.screening_status = 'pending'
    and l.phone_e164 is not null and btrim(l.phone_e164) <> ''
    and not exists (
      select 1 from suppression_list s
      where s.workspace_id = v_workspace_id and s.phone_hash = l.phone_hash
    );
  get diagnostics v_count = row_count;

  update lead_batches
  set screened_at = now(), status = 'ready', evidence_url = coalesce(p_evidence_url, evidence_url)
  where id = p_batch_id and workspace_id = v_workspace_id;

  return v_count;
end;
$$;

-- ===================================================================== 3
-- Role parity: allow data_manager to read and rotate workspace webhook tokens
-- alongside managers (matches src/lib/actions/intake.ts in Commit 1).
drop policy if exists lead_intake_tokens_data_manager on lead_intake_tokens;
create policy lead_intake_tokens_data_manager on lead_intake_tokens for all using (
  workspace_id = auth_workspace_id() and is_data_manager()
) with check (
  workspace_id = auth_workspace_id() and is_data_manager()
);
