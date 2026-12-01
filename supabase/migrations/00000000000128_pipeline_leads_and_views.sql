-- Pipeline: the lead list behind the board, and saved views.
--
-- pipeline_leads(filters) is SECURITY INVOKER, so row-level security on leads,
-- callbacks and calls still applies; on top of that it narrows each role the
-- same way the call sheet does (agent: own + unassigned; team lead: own team's;
-- lead gen caller: own only; managers and Data-only: everything). Every filter
-- is evaluated here, in one place, including the date-based ones (quiet N
-- days, overdue), so the board, the table, the CSV export and the saved views
-- always agree.
--
-- Filter keys (all optional; AND between keys, OR inside a list):
--   stage[]  disposition[]  campaign[]  agent[]  team[]  batch[]  compliance[]
--   quiet_days  last_contact_from  last_contact_to
--   next_action: overdue | today | upcoming | none
--   appointment: any | overdue | to_confirm   appointment_from  appointment_to
--   attempts_eq  attempts_min  at_limit
--   has_phone  has_email  has_website  q
-- campaign[]/agent[] accept the word "none" / "unassigned" for "no value".

create or replace function pipeline_leads(
  p_filters jsonb default '{}'::jsonb,
  p_limit int default 500,
  p_offset int default 0
) returns table (
  id uuid,
  campaign_id uuid,
  campaign_name text,
  company_name text,
  contact_name text,
  email text,
  phone_e164 text,
  website text,
  stage text,
  display_stage text,
  last_contact timestamptz,
  days_since_contact int,
  next_action text,
  next_action_at timestamptz,
  appointment_at timestamptz,
  callback_due_at timestamptz,
  attempts int,
  max_attempts int,
  assigned_to uuid,
  assigned_name text,
  last_outcome_code text,
  last_outcome_label text,
  last_outcome_at timestamptz,
  batch_id uuid,
  screening_status text,
  suppressed boolean,
  dial_block_reason text,
  stage_count bigint,
  total_count bigint
)
language plpgsql stable security invoker set search_path = public as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_role app_role := auth_role();
  v_now timestamptz := now();
  v_limit int := least(greatest(coalesce(p_limit, 500), 1), 1000);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  f jsonb := coalesce(p_filters, '{}'::jsonb);
  v_stage text[] := array(select jsonb_array_elements_text(f -> 'stage'));
  v_disp text[] := array(select jsonb_array_elements_text(f -> 'disposition'));
  v_camp text[] := array(select jsonb_array_elements_text(f -> 'campaign'));
  v_agent text[] := array(select jsonb_array_elements_text(f -> 'agent'));
  v_team text[] := array(select jsonb_array_elements_text(f -> 'team'));
  v_batch text[] := array(select jsonb_array_elements_text(f -> 'batch'));
  v_comp text[] := array(select jsonb_array_elements_text(f -> 'compliance'));
  v_quiet int := nullif(f ->> 'quiet_days', '')::int;
  v_lc_from timestamptz := nullif(f ->> 'last_contact_from', '')::timestamptz;
  v_lc_to timestamptz := nullif(f ->> 'last_contact_to', '')::timestamptz;
  v_next text := nullif(f ->> 'next_action', '');
  v_appt text := nullif(f ->> 'appointment', '');
  v_ap_from timestamptz := nullif(f ->> 'appointment_from', '')::timestamptz;
  v_ap_to timestamptz := nullif(f ->> 'appointment_to', '')::timestamptz;
  v_att_eq int := nullif(f ->> 'attempts_eq', '')::int;
  v_att_min int := nullif(f ->> 'attempts_min', '')::int;
  v_at_limit boolean := coalesce((f ->> 'at_limit')::boolean, false);
  v_has_phone boolean := (f ->> 'has_phone')::boolean;
  v_has_email boolean := (f ->> 'has_email')::boolean;
  v_has_site boolean := (f ->> 'has_website')::boolean;
  v_q text := lower(nullif(btrim(f ->> 'q'), ''));
begin
  if v_role is null or v_role not in ('super_admin', 'ops_manager', 'team_lead', 'agent', 'lead_gen_caller', 'data_manager') then
    raise exception 'The pipeline is not available for your role.' using errcode = '42501';
  end if;

  return query
  with base as (
    select
      l.id as lid, l.campaign_id as lcamp, c.name as lcamp_name,
      l.company_name as lcompany,
      coalesce(nullif(l.contact_name, ''), nullif(l.full_name, ''), nullif(btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')), '')) as lcontact,
      l.email as lemail, l.phone_e164 as lphone, l.website as lsite,
      l.stage as lstage,
      lead_display_stage(l.stage, l.appointment_at, l.last_attempt_at, l.last_contact_at, v_now) as dstage,
      greatest(l.last_attempt_at, l.last_contact_at) as llast,
      l.appointment_at as lappt, cb.due_at as cbdue,
      l.attempts as lattempts, coalesce(c.max_attempts, 6) as lmax,
      l.assigned_to as lassigned, pr.full_name as lassignee, pr.team_id as lteam,
      lo.code as ocode, lo.label as olabel, lo.at as oat,
      l.batch_id as lbatch, l.screening_status as lscreen,
      (supp.phone_hash is not null) as lsupp,
      (c.calling_window_start is not null and c.calling_window_end is not null
        and not ((v_now at time zone coalesce(c.timezone, 'UTC'))::time between c.calling_window_start and c.calling_window_end)) as loutside,
      case
        when cb.due_at is not null and (l.appointment_at is null or l.stage <> 'appointment_set' or cb.due_at <= l.appointment_at) then 'callback'
        when l.stage = 'appointment_set' and l.appointment_at is not null then 'appointment'
        else 'none'
      end as nkind,
      case
        when cb.due_at is not null and (l.appointment_at is null or l.stage <> 'appointment_set' or cb.due_at <= l.appointment_at) then cb.due_at
        when l.stage = 'appointment_set' then l.appointment_at
        else null
      end as nat
    from leads l
    left join campaigns c on c.id = l.campaign_id
    left join profiles pr on pr.id = l.assigned_to
    left join lateral (
      select k.due_at from callbacks k where k.lead_id = l.id and k.status = 'pending' order by k.due_at asc limit 1
    ) cb on true
    left join lateral (
      select d.code, d.label, k.disposed_at as at
      from calls k join dispositions d on d.id = k.disposition_id
      where k.lead_id = l.id and k.disposition_id is not null
      order by k.disposed_at desc nulls last limit 1
    ) lo on true
    left join suppression_list supp on supp.workspace_id = l.workspace_id and supp.phone_hash = l.phone_hash
    where l.workspace_id = auth_workspace_id()
      and (
        v_role in ('super_admin', 'ops_manager', 'data_manager')
        or (v_role = 'agent' and (l.assigned_to = v_uid or l.assigned_to is null or l.claimed_by = v_uid))
        or (v_role = 'team_lead' and (l.assigned_to is null or l.assigned_to = v_uid or l.assigned_to in (select my_team_members())))
        or (v_role = 'lead_gen_caller' and l.assigned_to = v_uid)
      )
  ),
  filtered as (
    select b.*,
           count(*) over () as total,
           count(*) over (partition by b.dstage) as scount
    from base b
    where (cardinality(v_stage) = 0 or b.dstage = any (v_stage))
      and (cardinality(v_disp) = 0 or b.ocode = any (v_disp))
      and (cardinality(v_camp) = 0 or b.lcamp::text = any (v_camp) or ('none' = any (v_camp) and b.lcamp is null))
      and (cardinality(v_agent) = 0 or b.lassigned::text = any (v_agent) or ('unassigned' = any (v_agent) and b.lassigned is null))
      and (cardinality(v_team) = 0 or b.lteam::text = any (v_team))
      and (cardinality(v_batch) = 0 or b.lbatch::text = any (v_batch))
      and (v_quiet is null or (b.llast is not null and b.llast < v_now - make_interval(days => v_quiet)))
      and (v_lc_from is null or b.llast >= v_lc_from)
      and (v_lc_to is null or b.llast < v_lc_to)
      and (v_next is null or case v_next
            when 'overdue' then b.nat < v_now
            when 'today' then b.nat >= date_trunc('day', v_now) and b.nat < date_trunc('day', v_now) + interval '1 day'
            when 'upcoming' then b.nat > v_now
            when 'none' then b.nat is null
            else true end)
      and (v_appt is null or case v_appt
            when 'any' then b.lappt is not null
            when 'overdue' then b.dstage = 'appointment_overdue'
            when 'to_confirm' then b.lstage = 'appointment_set' and b.lappt >= v_now and b.ocode is distinct from 'appointment_confirmed'
            else true end)
      and (v_ap_from is null or b.lappt >= v_ap_from)
      and (v_ap_to is null or b.lappt < v_ap_to)
      and (v_att_eq is null or b.lattempts = v_att_eq)
      and (v_att_min is null or b.lattempts >= v_att_min)
      and (not v_at_limit or b.lattempts >= b.lmax)
      and (v_has_phone is null or ((b.lphone is not null and btrim(b.lphone) <> '') = v_has_phone))
      and (v_has_email is null or ((b.lemail is not null and btrim(b.lemail) <> '') = v_has_email))
      and (v_has_site is null or ((b.lsite is not null and btrim(b.lsite) <> '') = v_has_site))
      and (cardinality(v_comp) = 0
           or ('suppressed' = any (v_comp) and b.lsupp)
           or ('screened' = any (v_comp) and b.lscreen = 'passed')
           or ('outside_window' = any (v_comp) and b.loutside))
      and (v_q is null
           or strpos(lower(coalesce(b.lcompany, '')), v_q) > 0
           or strpos(lower(coalesce(b.lcontact, '')), v_q) > 0
           or strpos(lower(coalesce(b.lemail, '')), v_q) > 0
           or strpos(coalesce(b.lphone, ''), v_q) > 0)
  ),
  page as (
    select * from filtered fl
    order by
      (case when fl.cbdue <= v_now or fl.dstage = 'appointment_overdue' then 0 else 1 end),
      coalesce(fl.cbdue, fl.lappt, 'infinity'::timestamptz) asc,
      fl.llast asc nulls first,
      fl.lid
    limit v_limit offset v_offset
  )
  select
    p.lid, p.lcamp, p.lcamp_name, p.lcompany, p.lcontact, p.lemail, p.lphone, p.lsite,
    p.lstage, p.dstage,
    p.llast,
    case when p.llast is null then null else floor(extract(epoch from (v_now - p.llast)) / 86400)::int end,
    p.nkind, p.nat, p.lappt, p.cbdue,
    p.lattempts, p.lmax,
    p.lassigned, p.lassignee,
    p.ocode, p.olabel, p.oat,
    p.lbatch, p.lscreen, p.lsupp,
    case
      when p.lstage in ('won', 'lost') or v_role = 'data_manager' then null
      else lead_dial_block_reason(p.lid, v_uid)
    end,
    p.scount, p.total
  from page p
  order by
    (case when p.cbdue <= v_now or p.dstage = 'appointment_overdue' then 0 else 1 end),
    coalesce(p.cbdue, p.lappt, 'infinity'::timestamptz) asc,
    p.llast asc nulls first,
    p.lid;
end;
$$;
revoke execute on function pipeline_leads(jsonb, int, int) from public, anon;
grant execute on function pipeline_leads(jsonb, int, int) to authenticated;

-- ----------------------------------------------------------- saved views
create table if not exists lead_views (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  owner_id uuid not null references profiles(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 60),
  filters jsonb not null default '{}'::jsonb,
  -- private: just the owner; team: the owner's team; workspace: everyone who can open the pipeline.
  shared_scope text not null default 'private' check (shared_scope in ('private', 'team', 'workspace')),
  team_id uuid references teams(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint lead_views_team_scope check ((shared_scope = 'team') = (team_id is not null))
);
create index if not exists lead_views_workspace_idx on lead_views (workspace_id, owner_id);
alter table lead_views enable row level security;

create policy lead_views_select on lead_views for select using (
  workspace_id = auth_workspace_id() and (
    owner_id = auth.uid()
    or shared_scope = 'workspace'
    or (shared_scope = 'team' and team_id = my_team_id())
    or is_workspace_manager()
  )
);
-- Sharing wider than yourself is for people who run a team or the floor.
create policy lead_views_insert on lead_views for insert with check (
  workspace_id = auth_workspace_id() and owner_id = auth.uid() and (
    shared_scope = 'private'
    or auth_role() in ('super_admin', 'ops_manager', 'team_lead')
  )
);
create policy lead_views_update on lead_views for update
  using (workspace_id = auth_workspace_id() and (owner_id = auth.uid() or is_workspace_manager()))
  with check (workspace_id = auth_workspace_id() and (
    shared_scope = 'private' or auth_role() in ('super_admin', 'ops_manager', 'team_lead')
  ));
create policy lead_views_delete on lead_views for delete
  using (workspace_id = auth_workspace_id() and (owner_id = auth.uid() or is_workspace_manager()));
create trigger lead_views_audit
  after insert or update or delete on lead_views
  for each row execute function audit_row_change('lead_view');
