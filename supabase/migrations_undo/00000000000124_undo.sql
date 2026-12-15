-- Rollback for migration 00000000000124_rpc_auto_assign_and_batch_screening_fixes.sql.
-- Drops lead_intake_tokens_data_manager and restores auto_assign_campaign_leads()
-- and screen_lead_batch() to migration 117.

drop policy if exists lead_intake_tokens_data_manager on lead_intake_tokens;

create or replace function screen_lead_batch(p_batch_id uuid, p_evidence_url text) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_workspace_id uuid := auth_workspace_id();
  v_count int;
begin
  if not is_data_admin() then
    raise exception 'only a workspace manager can screen a batch';
  end if;

  update leads
  set screening_status = 'passed', screened_at = now()
  where batch_id = p_batch_id
    and workspace_id = v_workspace_id
    and screening_status = 'pending';
  get diagnostics v_count = row_count;

  update lead_batches
  set screened_at = now(), status = 'ready', evidence_url = coalesce(p_evidence_url, evidence_url)
  where id = p_batch_id and workspace_id = v_workspace_id;

  return v_count;
end;
$$;

create or replace function auto_assign_campaign_leads(p_campaign_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid := auth_workspace_id();
  v_count int;
begin
  if not is_data_admin() then
    raise exception 'only a workspace manager can assign leads';
  end if;
  if not exists (select 1 from campaigns where id = p_campaign_id and workspace_id = v_ws) then
    raise exception 'campaign not found';
  end if;

  with roster as (
    select
      ca.user_id,
      row_number() over (order by ca.created_at, ca.user_id) as ord,
      greatest(
        ca.daily_target - (
          select count(*) from leads l
          where l.campaign_id = p_campaign_id and l.assigned_to = ca.user_id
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
      and l.assigned_to is null
      and l.screening_status = 'passed'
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
