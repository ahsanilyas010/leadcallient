-- Campaign picker for the call sheet and the dial workspace.
--
-- Why: an agent on several campaigns could not choose which one to work.
--   * call_sheet() returned the 300 most urgent rows overall, so one big
--     campaign pushed the others off the sheet entirely, and the board's
--     campaign filter only searched those 300 rows.
--   * next_lead_for_agent() always served the oldest dialable lead across
--     every rostered campaign.
--
-- What changes:
--   1. call_sheet(p_limit, p_campaign_id, p_no_campaign)
--      - No campaign picked (the overview): p_limit is shared between the
--        caller's campaigns, most urgent first within each. Every campaign
--        gets an even split; what a small campaign leaves unused goes to the
--        others. p_limit stays the most rows returned.
--      - p_campaign_id set: that campaign's p_limit most urgent rows.
--      - p_no_campaign true: the rows that belong to no campaign.
--      Visibility, buckets, ordering and the returned columns are unchanged
--      from migration 105. total_count is the number of rows the caller could
--      see in the picked scope.
--   2. call_sheet_campaigns(): the campaigns on the caller's sheet with their
--      row counts, for the picker.
--   3. next_lead_for_agent(p_agent_id, p_campaign_id): with a campaign picked,
--      queues 1 and 2 serve only that campaign and queue 3 (leads with no
--      campaign) is skipped. Every other rule is exactly migration 122's.
--   4. dial_queue_diagnosis(p_campaign_id): with a campaign picked, the counts
--      cover that campaign only, so the dial workspace can say why the picked
--      campaign has nothing to dial. The counting rules are migration 122's.
--
-- All three keep working for callers that pass only the old arguments. The
-- old signatures are dropped so PostgREST never has two candidates to choose
-- from. Apply this file as a single transaction; it can be run again safely.

-- ------------------------------------------------------------ call sheet
drop function if exists call_sheet(int);
drop function if exists call_sheet(int, uuid, boolean);

create function call_sheet(
  p_limit int default 300,
  p_campaign_id uuid default null,
  p_no_campaign boolean default false
)
returns table (
  id uuid,
  kind text,
  campaign_id uuid,
  campaign_name text,
  bucket text,
  company_name text,
  full_name text,
  first_name text,
  last_name text,
  contact_name text,
  email text,
  phone_e164 text,
  website text,
  agent_notes text,
  next_step text,
  appointment_at timestamptz,
  imported_last_contact_at timestamptz,
  last_attempt_at timestamptz,
  last_contact timestamptz,
  status text,
  assigned_to uuid,
  attempts int,
  max_attempts int,
  custom jsonb,
  job_title text,
  address_line1 text,
  city text,
  region text,
  postcode text,
  country_hint text,
  callback_id uuid,
  callback_due_at timestamptz,
  last_outcome_code text,
  last_outcome_label text,
  last_outcome_at timestamptz,
  last_outcome_notes text,
  claimed_by_me boolean,
  dial_block_reason text,
  total_count bigint
)
language plpgsql stable security invoker set search_path = public as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_role app_role := auth_role();
  v_limit int := least(greatest(coalesce(p_limit, 300), 1), 1000);
  -- One campaign's sheet (or the sheet of leads with no campaign) rather than
  -- the overview of every campaign.
  v_none boolean := p_campaign_id is null and coalesce(p_no_campaign, false);
  v_one boolean := p_campaign_id is not null or coalesce(p_no_campaign, false);
begin
  if v_role is null or v_role not in ('super_admin', 'ops_manager', 'team_lead', 'agent') then
    raise exception 'The call sheet is not available for your role.' using errcode = '42501';
  end if;

  return query
  with base as (
    select
      l.id as b_id, 'lead'::text as b_kind, l.campaign_id as b_campaign_id, c.name as b_campaign_name,
      l.company_name as b_company_name, l.full_name as b_full_name, l.first_name as b_first_name,
      l.last_name as b_last_name, l.contact_name as b_contact_name, l.email as b_email,
      l.phone_e164 as b_phone, l.website as b_website, l.agent_notes as b_agent_notes,
      l.next_step as b_next_step, l.appointment_at as b_appointment_at,
      l.last_contact_at as b_imported_last_contact_at, l.last_attempt_at as b_last_attempt_at,
      greatest(l.last_attempt_at, l.last_contact_at) as b_last_contact,
      l.status as b_status, l.assigned_to as b_assigned_to, l.attempts as b_attempts,
      c.max_attempts as b_max_attempts, l.custom as b_custom, l.job_title as b_job_title,
      l.address_line1 as b_address_line1, l.city as b_city, l.region as b_region,
      l.postcode as b_postcode, null::text as b_country_hint,
      cb.id as b_callback_id, cb.due_at as b_callback_due_at,
      lo.code as b_last_outcome_code, lo.label as b_last_outcome_label,
      lo.at as b_last_outcome_at, lo.notes as b_last_outcome_notes,
      (l.claimed_by = v_uid and l.claimed_at >= now() - interval '10 minutes') as b_claimed_by_me,
      l.created_at as b_created_at
    from leads l
    left join campaigns c on c.id = l.campaign_id
    left join lateral (
      select k.id, k.due_at from callbacks k
      where k.lead_id = l.id and k.agent_id = v_uid and k.status = 'pending'
      order by k.due_at asc limit 1
    ) cb on true
    left join lateral (
      select d.code, d.label, k.disposed_at as at, k.notes
      from calls k join dispositions d on d.id = k.disposition_id
      where k.lead_id = l.id and k.disposition_id is not null
      order by k.disposed_at desc nulls last limit 1
    ) lo on true
    where l.workspace_id = auth_workspace_id()
      and l.status not in ('rejected', 'converted')
      and (p_campaign_id is null or l.campaign_id = p_campaign_id)
      and (not v_none or l.campaign_id is null)
      and (
        v_role in ('super_admin', 'ops_manager')
        or (v_role = 'agent' and (l.assigned_to = v_uid or l.assigned_to is null or l.claimed_by = v_uid))
        or (v_role = 'team_lead' and (l.assigned_to is null or l.assigned_to = v_uid or l.assigned_to in (select my_team_members())))
      )
    union all
    select
      u.id, 'contact'::text, u.campaign_id, c.name,
      u.company_name, u.full_name, null::text, null::text, null::text, u.email,
      null::text, null::text, null::text, null::text, null::timestamptz,
      null::timestamptz, null::timestamptz,
      null::timestamptz,
      'new'::text, u.assigned_to, 0, c.max_attempts, u.custom, null::text,
      null::text, u.city, null::text, null::text, u.country_hint,
      null::uuid, null::timestamptz,
      null::text, null::text, null::timestamptz, null::text,
      false,
      u.created_at
    from unphoned_contacts u
    left join campaigns c on c.id = u.campaign_id
    where u.workspace_id = auth_workspace_id()
      and u.promoted_lead_id is null
      and (p_campaign_id is null or u.campaign_id = p_campaign_id)
      and (not v_none or u.campaign_id is null)
      and (
        v_role in ('super_admin', 'ops_manager')
        or (v_role = 'agent' and u.assigned_to = v_uid)
        or (v_role = 'team_lead' and (u.assigned_to = v_uid or u.assigned_to in (select my_team_members())))
      )
  ),
  bucketed as (
    select b.*,
      case
        when b.b_kind = 'contact' then 'new'
        when (b.b_appointment_at is not null and b.b_appointment_at < now())
          or (b.b_callback_due_at is not null and b.b_callback_due_at <= now()) then 'overdue'
        when b.b_appointment_at is not null then 'upcoming'
        when b.b_callback_due_at is not null then 'callback'
        when b.b_attempts = 0 and b.b_last_contact is null then 'new'
        when b.b_last_contact is null or b.b_last_contact < now() - interval '7 days' then 'reengage'
        else 'recent'
      end as bucket_calc
    from base b
  ),
  -- Most urgent first within each campaign, so the overview can keep a fair
  -- share of every campaign instead of the most urgent rows overall (which let
  -- one big campaign push the others off the sheet).
  ranked as (
    select z.*,
      row_number() over (
        partition by z.b_campaign_id
        order by
          case z.bucket_calc when 'overdue' then 0 when 'upcoming' then 1 when 'callback' then 2
            when 'new' then 3 when 'reengage' then 4 else 5 end,
          least(z.b_appointment_at, z.b_callback_due_at) asc nulls last,
          z.b_last_contact asc nulls first,
          z.b_created_at asc
      ) as rn,
      count(*) over (partition by z.b_campaign_id) as camp_size,
      count(*) over () as all_count
    from bucketed z
  ),
  -- One row per campaign on the sheet ("no campaign" counts as one), with an
  -- even split of the limit.
  shares as (
    select r.camp_size as s_size, greatest(v_limit / count(*) over (), 1) as s_base
    from ranked r
    where r.rn = 1
  ),
  -- Rows a campaign may show in the overview: the even split, plus what the
  -- campaigns smaller than their split leave unused, shared between the rest.
  quota as (
    select (
      max(s.s_base)
      + coalesce(sum(greatest(s.s_base - s.s_size, 0)), 0)::bigint
        / greatest(count(*) filter (where s.s_size > s.s_base), 1)
    )::bigint as q
    from shares s
  )
  select
    z.b_id, z.b_kind, z.b_campaign_id, z.b_campaign_name, z.bucket_calc,
    z.b_company_name, z.b_full_name, z.b_first_name, z.b_last_name, z.b_contact_name, z.b_email,
    z.b_phone, z.b_website, z.b_agent_notes, z.b_next_step, z.b_appointment_at,
    z.b_imported_last_contact_at, z.b_last_attempt_at, z.b_last_contact,
    z.b_status, z.b_assigned_to, z.b_attempts, z.b_max_attempts, z.b_custom, z.b_job_title,
    z.b_address_line1, z.b_city, z.b_region, z.b_postcode, z.b_country_hint,
    z.b_callback_id, z.b_callback_due_at,
    z.b_last_outcome_code, z.b_last_outcome_label, z.b_last_outcome_at, z.b_last_outcome_notes,
    coalesce(z.b_claimed_by_me, false),
    case when z.b_kind = 'lead' then lead_dial_block_reason(z.b_id, v_uid) else null end,
    z.all_count
  from ranked z
  -- One campaign: its p_limit most urgent rows. Overview: each campaign's
  -- share, most urgent first, p_limit rows at most in total.
  where z.rn <= case when v_one then v_limit else (select q.q from quota q) end
  order by
    case z.bucket_calc when 'overdue' then 0 when 'upcoming' then 1 when 'callback' then 2
      when 'new' then 3 when 'reengage' then 4 else 5 end,
    least(z.b_appointment_at, z.b_callback_due_at) asc nulls last,
    z.b_last_contact asc nulls first,
    z.b_created_at asc
  limit v_limit;
end;
$$;
revoke execute on function call_sheet(int, uuid, boolean) from public, anon;
grant execute on function call_sheet(int, uuid, boolean) to authenticated;

-- ------------------------------------------------- campaigns on the sheet
-- The caller's campaigns with the number of rows call_sheet() can show for
-- each. The visibility rules here must stay in step with call_sheet() above.
create or replace function call_sheet_campaigns()
returns table (
  campaign_id uuid,
  campaign_name text,
  item_count bigint
)
language plpgsql stable security invoker set search_path = public as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_role app_role := auth_role();
begin
  if v_role is null or v_role not in ('super_admin', 'ops_manager', 'team_lead', 'agent') then
    raise exception 'The call sheet is not available for your role.' using errcode = '42501';
  end if;

  return query
  select x.cid, c.name, count(*)
  from (
    select l.campaign_id as cid
    from leads l
    where l.workspace_id = auth_workspace_id()
      and l.status not in ('rejected', 'converted')
      and (
        v_role in ('super_admin', 'ops_manager')
        or (v_role = 'agent' and (l.assigned_to = v_uid or l.assigned_to is null or l.claimed_by = v_uid))
        or (v_role = 'team_lead' and (l.assigned_to is null or l.assigned_to = v_uid or l.assigned_to in (select my_team_members())))
      )
    union all
    select u.campaign_id
    from unphoned_contacts u
    where u.workspace_id = auth_workspace_id()
      and u.promoted_lead_id is null
      and (
        v_role in ('super_admin', 'ops_manager')
        or (v_role = 'agent' and u.assigned_to = v_uid)
        or (v_role = 'team_lead' and (u.assigned_to = v_uid or u.assigned_to in (select my_team_members())))
      )
  ) x
  left join campaigns c on c.id = x.cid
  group by x.cid, c.name
  order by c.name asc nulls last;
end;
$$;
revoke execute on function call_sheet_campaigns() from public, anon;
grant execute on function call_sheet_campaigns() to authenticated;

-- ----------------------------------------------------------------- queue
drop function if exists next_lead_for_agent(uuid);
drop function if exists next_lead_for_agent(uuid, uuid);

create function next_lead_for_agent(p_agent_id uuid, p_campaign_id uuid default null) returns leads
language plpgsql security definer set search_path = public as $$
declare
  v_workspace_id uuid;
  v_workspace workspaces;
  v_lead leads;
  v_claim_ttl constant interval := interval '10 minutes';
  v_default_max_attempts constant int := 6;
  v_default_cooling_off constant interval := interval '24 hours';
begin
  if p_agent_id is distinct from auth.uid() then
    raise exception 'agents can only pull their own next lead';
  end if;

  v_workspace_id := auth_workspace_id();
  select * into v_workspace from workspaces where id = v_workspace_id;

  -- Queue 1: a due-now callback assigned to this agent (in the picked
  -- campaign, when one is picked).
  select l.* into v_lead
  from callbacks cb
  join leads l on l.id = cb.lead_id
  left join campaigns c on c.id = l.campaign_id
  where cb.workspace_id = v_workspace_id
    and cb.agent_id = p_agent_id
    and cb.status = 'pending'
    and cb.due_at <= now()
    and (p_campaign_id is null or l.campaign_id = p_campaign_id)
    and l.deleted_at is null
    and (c.id is null or c.status = 'active')
    and l.phone_e164 is not null and btrim(l.phone_e164) <> ''
    and l.status not in ('rejected', 'converted', 'qualified')
    and (not coalesce(c.require_screening, v_workspace.require_screening) or (l.screening_status = 'passed' and l.screened_at is not null))
    and (l.claimed_by is null or l.claimed_at < now() - v_claim_ttl)
    and l.attempts < coalesce(c.max_attempts, v_default_max_attempts)
    and not exists (
      select 1 from suppression_list s where s.workspace_id = v_workspace_id and s.phone_hash = l.phone_hash
    )
    and (not v_workspace.is_demo or l.phone_e164 = any(v_workspace.demo_allowed_numbers))
  order by cb.due_at asc
  limit 1
  for update of l skip locked;

  if v_lead.id is not null then
    update leads set claimed_by = p_agent_id, claimed_at = now() where id = v_lead.id returning * into v_lead;
    return v_lead;
  end if;

  -- Queue 2: a fresh, dialable lead in one of this agent's campaigns, or in
  -- the picked campaign only.
  select l.* into v_lead
  from leads l
  join campaigns c on c.id = l.campaign_id
  join campaign_assignments ca on ca.campaign_id = c.id and ca.user_id = p_agent_id
  where l.workspace_id = v_workspace_id
    and (p_campaign_id is null or l.campaign_id = p_campaign_id)
    and l.deleted_at is null
    and c.status = 'active'
    and l.phone_e164 is not null and btrim(l.phone_e164) <> ''
    and l.status not in ('rejected', 'converted', 'qualified')
    and (l.assigned_to is null or l.assigned_to = p_agent_id)
    and (not coalesce(c.require_screening, v_workspace.require_screening) or (l.screening_status = 'passed' and l.screened_at is not null))
    and (l.claimed_by is null or l.claimed_at < now() - v_claim_ttl)
    and l.attempts < c.max_attempts
    and (l.last_attempt_at is null or l.last_attempt_at < now() - (c.cooling_off_hours || ' hours')::interval)
    and (
      c.calling_window_start is null or c.calling_window_end is null
      or (now() at time zone coalesce(c.timezone, 'UTC'))::time between c.calling_window_start and c.calling_window_end
    )
    and not exists (
      select 1 from suppression_list s where s.workspace_id = v_workspace_id and s.phone_hash = l.phone_hash
    )
    and (not v_workspace.is_demo or l.phone_e164 = any(v_workspace.demo_allowed_numbers))
  order by l.created_at asc
  limit 1
  for update of l skip locked;

  if v_lead.id is not null then
    update leads set claimed_by = p_agent_id, claimed_at = now() where id = v_lead.id returning * into v_lead;
    return v_lead;
  end if;

  -- Queue 3: the agent's own list: leads assigned to them that belong to no
  -- campaign. Campaign defaults apply (attempts, cooling-off); no window.
  -- Skipped when a campaign is picked.
  select l.* into v_lead
  from leads l
  where l.workspace_id = v_workspace_id
    and p_campaign_id is null
    and l.deleted_at is null
    and l.campaign_id is null
    and l.assigned_to = p_agent_id
    and l.phone_e164 is not null and btrim(l.phone_e164) <> ''
    and l.status not in ('rejected', 'converted', 'qualified')
    and (not v_workspace.require_screening or (l.screening_status = 'passed' and l.screened_at is not null))
    and (l.claimed_by is null or l.claimed_at < now() - v_claim_ttl)
    and l.attempts < v_default_max_attempts
    and (l.last_attempt_at is null or l.last_attempt_at < now() - v_default_cooling_off)
    and not exists (
      select 1 from suppression_list s where s.workspace_id = v_workspace_id and s.phone_hash = l.phone_hash
    )
    and (not v_workspace.is_demo or l.phone_e164 = any(v_workspace.demo_allowed_numbers))
  order by l.created_at asc
  limit 1
  for update of l skip locked;

  if v_lead.id is null then
    return null;
  end if;

  update leads set claimed_by = p_agent_id, claimed_at = now() where id = v_lead.id returning * into v_lead;
  return v_lead;
end;
$$;
revoke execute on function next_lead_for_agent(uuid, uuid) from public, anon;
grant execute on function next_lead_for_agent(uuid, uuid) to authenticated;

-- ------------------------------------------------------------- diagnosis
drop function if exists dial_queue_diagnosis();
drop function if exists dial_queue_diagnosis(uuid);

create function dial_queue_diagnosis(p_campaign_id uuid default null) returns table (
  is_demo boolean,
  rostered_campaigns int,
  active_campaigns int,
  in_window_campaigns int,
  paused_campaign_name text,
  outside_campaign_name text,
  outside_window_start text,
  outside_window_end text,
  outside_timezone text,
  leads_in_rostered_campaigns int,
  leads_considered int,
  pending_screening int,
  failed_screening int,
  expired_screening int,
  assigned_elsewhere int,
  attempts_exhausted int,
  suppressed int,
  cooling_off int,
  claimed int,
  demo_blocked int,
  dialable int
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_ws uuid := auth_workspace_id();
  v_ttl constant interval := interval '10 minutes';
  v_default_max_attempts constant int := 6;
  v_default_cooling_off_hours constant int := 24;
  v_workspace workspaces;
begin
  if v_uid is null or v_ws is null then
    raise exception 'sign in to see why your queue is empty';
  end if;
  if auth_role() not in ('super_admin', 'ops_manager', 'team_lead', 'agent', 'qa_analyst') then
    raise exception 'only staff who can dial can use this';
  end if;
  select * into v_workspace from workspaces where id = v_ws;

  return query
  with camp as (
    select c.id, c.name, c.status, c.max_attempts, c.cooling_off_hours, c.timezone,
           c.calling_window_start, c.calling_window_end,
           coalesce(c.require_screening, v_workspace.require_screening) as req_screen,
           (
             c.calling_window_start is null or c.calling_window_end is null
             or (now() at time zone coalesce(c.timezone, 'UTC'))::time between c.calling_window_start and c.calling_window_end
           ) as in_window
    from campaigns c
    join campaign_assignments ca on ca.campaign_id = c.id and ca.user_id = v_uid
    where c.workspace_id = v_ws
      and (p_campaign_id is null or c.id = p_campaign_id)
  ),
  servable as (
    select * from camp where status = 'active' and in_window
  ),
  considered as (
    select l.*, s.max_attempts as c_max_attempts, s.cooling_off_hours as c_cooling_off_hours, s.req_screen
    from leads l
    join servable s on s.id = l.campaign_id
    where l.workspace_id = v_ws
      and l.deleted_at is null
      and l.phone_e164 is not null and btrim(l.phone_e164) <> ''
      and l.status not in ('rejected', 'converted', 'qualified')
    union all
    select l.*, v_default_max_attempts, v_default_cooling_off_hours, v_workspace.require_screening
    from leads l
    where l.workspace_id = v_ws
      and p_campaign_id is null
      and l.deleted_at is null
      and l.campaign_id is null
      and l.assigned_to = v_uid
      and l.phone_e164 is not null and btrim(l.phone_e164) <> ''
      and l.status not in ('rejected', 'converted', 'qualified')
  ),
  state as (
    select case
      when l.req_screen and l.screening_status = 'failed' then 'failed'
      when l.req_screen and l.screening_status = 'expired' then 'expired'
      when l.req_screen and (l.screening_status <> 'passed' or l.screened_at is null) then 'pending'
      when l.assigned_to is not null and l.assigned_to <> v_uid then 'elsewhere'
      when l.attempts >= l.c_max_attempts then 'exhausted'
      when exists (select 1 from suppression_list sl where sl.workspace_id = v_ws and sl.phone_hash = l.phone_hash) then 'suppressed'
      when l.last_attempt_at is not null and l.last_attempt_at >= now() - (l.c_cooling_off_hours || ' hours')::interval then 'cooling'
      when l.claimed_by is not null and l.claimed_at >= now() - v_ttl then 'claimed'
      when v_workspace.is_demo and not (l.phone_e164 = any(v_workspace.demo_allowed_numbers)) then 'demo'
      else 'dialable'
    end as kind
    from considered l
  )
  select
    v_workspace.is_demo,
    (select count(*)::int from camp),
    (select count(*)::int from camp where status = 'active'),
    (select count(*)::int from servable),
    (select name from camp where status = 'paused' order by name limit 1),
    (select name from camp where status = 'active' and not in_window order by name limit 1),
    (select to_char(calling_window_start, 'HH24:MI') from camp where status = 'active' and not in_window order by name limit 1),
    (select to_char(calling_window_end, 'HH24:MI') from camp where status = 'active' and not in_window order by name limit 1),
    (select timezone from camp where status = 'active' and not in_window order by name limit 1),
    (select count(*)::int from leads l join camp c on c.id = l.campaign_id
      where l.workspace_id = v_ws and l.deleted_at is null
        and l.phone_e164 is not null and btrim(l.phone_e164) <> ''
        and l.status not in ('rejected', 'converted', 'qualified'))
      + (select count(*)::int from leads l where l.workspace_id = v_ws and l.deleted_at is null
           and p_campaign_id is null
           and l.campaign_id is null and l.assigned_to = v_uid
           and l.phone_e164 is not null and btrim(l.phone_e164) <> ''
           and l.status not in ('rejected', 'converted', 'qualified')),
    (select count(*)::int from state),
    (select count(*)::int from state where kind = 'pending'),
    (select count(*)::int from state where kind = 'failed'),
    (select count(*)::int from state where kind = 'expired'),
    (select count(*)::int from state where kind = 'elsewhere'),
    (select count(*)::int from state where kind = 'exhausted'),
    (select count(*)::int from state where kind = 'suppressed'),
    (select count(*)::int from state where kind = 'cooling'),
    (select count(*)::int from state where kind = 'claimed'),
    (select count(*)::int from state where kind = 'demo'),
    (select count(*)::int from state where kind = 'dialable');
end;
$$;
revoke execute on function dial_queue_diagnosis(uuid) from public, anon;
grant execute on function dial_queue_diagnosis(uuid) to authenticated;
