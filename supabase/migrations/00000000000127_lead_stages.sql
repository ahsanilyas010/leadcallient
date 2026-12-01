-- Pipeline stages.
--
-- Every lead sits in exactly one stage. Six are stored and moved by people or
-- by an outcome (new, contacted, callback, interested, appointment_set, close,
-- plus the two end states won and lost). Two more are CALCULATED from dates,
-- never typed in, so they can't go stale:
--   appointment_overdue : stored stage is appointment_set and its time has passed
--   reengage            : no contact for 7+ days and no next action booked
-- lead_display_stage() is the one definition of that, used by the pipeline
-- board, its filters and its saved views.
--
-- The old leads.status keeps working: the trigger below keeps status and
-- stage in step both ways, so existing screens (call sheet, lead lists, bulk
-- edit) don't need to know about stages.

alter table leads
  add column if not exists stage text not null default 'new'
    check (stage in ('new', 'contacted', 'callback', 'interested', 'appointment_set', 'close', 'won', 'lost')),
  add column if not exists stage_changed_at timestamptz;

-- One-off backfill from what we already know. The audit trigger is switched
-- off for it: one audit row per lead for a derived value would only be noise.
alter table leads disable trigger leads_audit;
update leads set stage = case
  when status = 'converted' then 'won'
  when status = 'rejected' then 'lost'
  when exists (select 1 from callbacks cb where cb.lead_id = leads.id and cb.status = 'pending') then 'callback'
  when appointment_at is not null then 'appointment_set'
  when status = 'qualified' then 'interested'
  when attempts > 0 or status = 'contacted' then 'contacted'
  else 'new'
end;
alter table leads enable trigger leads_audit;

create index if not exists leads_workspace_stage_idx on leads (workspace_id, stage);

-- ------------------------------------------------------- status <-> stage
create or replace function leads_sync_stage_status() returns trigger
language plpgsql as $$
begin
  if new.stage is distinct from old.stage then
    new.stage_changed_at := now();
    if new.stage = 'won' then
      new.status := 'converted';
    elsif new.stage = 'lost' then
      new.status := 'rejected';
    elsif old.stage in ('won', 'lost') and new.status in ('converted', 'rejected') then
      new.status := 'contacted';
    end if;
  elsif new.status is distinct from old.status then
    if new.status = 'converted' then
      new.stage := 'won';
    elsif new.status = 'rejected' then
      new.stage := 'lost';
    elsif new.status = 'qualified' and new.stage in ('new', 'contacted') then
      new.stage := 'interested';
    elsif new.status = 'contacted' and new.stage = 'new' then
      new.stage := 'contacted';
    elsif old.status in ('converted', 'rejected') and new.status not in ('converted', 'rejected') and new.stage in ('won', 'lost') then
      new.stage := 'contacted';
    end if;
    if new.stage is distinct from old.stage then
      new.stage_changed_at := now();
    end if;
  end if;
  return new;
end;
$$;
create trigger leads_sync_stage_status_trg
  before update of stage, status on leads
  for each row execute function leads_sync_stage_status();

-- ----------------------------------------------------- the one definition
create or replace function lead_display_stage(
  p_stage text,
  p_appointment_at timestamptz,
  p_last_attempt_at timestamptz,
  p_last_contact_at timestamptz,
  p_now timestamptz default now(),
  p_quiet_days int default 7
) returns text
language sql immutable as $$
  select case
    when p_stage in ('won', 'lost') then p_stage
    when p_stage = 'appointment_set' and p_appointment_at is not null and p_appointment_at < p_now then 'appointment_overdue'
    when p_stage in ('new', 'contacted', 'interested', 'close')
         and greatest(p_last_attempt_at, p_last_contact_at) is not null
         and greatest(p_last_attempt_at, p_last_contact_at) < p_now - make_interval(days => p_quiet_days) then 'reengage'
    else p_stage
  end
$$;

-- ---------------------------------------------------------- stage history
create table if not exists lead_stage_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  from_stage text not null,
  to_stage text not null,
  disposition_id uuid references dispositions(id) on delete set null,
  note text check (note is null or length(note) <= 2000),
  due_at timestamptz,
  actor_id uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists lead_stage_events_lead_idx on lead_stage_events (lead_id, created_at desc);
alter table lead_stage_events enable row level security;
create policy lead_stage_events_select on lead_stage_events for select using (
  workspace_id = auth_workspace_id()
  and (is_workspace_manager() or auth_role() = 'team_lead' or actor_id = auth.uid())
);
-- No insert policy: rows are written by move_lead_stage() and record_call_attempt().

-- ------------------------------------------------------- who may work a lead
create or replace function can_work_lead(p_lead_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from leads l
    where l.id = p_lead_id
      and l.workspace_id = auth_workspace_id()
      and (
        auth_role() in ('super_admin', 'ops_manager')
        or (auth_role() = 'agent' and (l.assigned_to = auth.uid() or l.assigned_to is null or l.claimed_by = auth.uid()))
        or (auth_role() = 'team_lead' and (l.assigned_to is null or l.assigned_to = auth.uid() or l.assigned_to in (select my_team_members())))
        or (auth_role() = 'lead_gen_caller' and l.assigned_to = auth.uid())
      )
  )
$$;
revoke execute on function can_work_lead(uuid) from public, anon;
grant execute on function can_work_lead(uuid) to authenticated;

-- ------------------------------------------------------------- move a lead
-- Drag-and-drop on the board. One transaction: stage, the callback or
-- appointment it implies, suppression if the outcome says do-not-call, and a
-- stage-history row saying who moved it, when, and from/to.
create or replace function move_lead_stage(
  p_lead_id uuid,
  p_stage text,
  p_disposition_code text default null,
  p_note text default null,
  p_due_at timestamptz default null
) returns leads
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_ws uuid := auth_workspace_id();
  v_lead leads;
  v_from text;
  v_disp dispositions;
begin
  if v_uid is null or v_ws is null then
    raise exception 'Not signed in.';
  end if;
  if p_stage not in ('new', 'contacted', 'callback', 'interested', 'appointment_set', 'close', 'won', 'lost') then
    raise exception 'That stage can''t be set by hand.';
  end if;
  if not can_work_lead(p_lead_id) then
    raise exception 'You can''t move this lead.';
  end if;

  select * into v_lead from leads where id = p_lead_id and workspace_id = v_ws for update;
  if v_lead.id is null then
    raise exception 'Lead not found.';
  end if;
  v_from := v_lead.stage;

  if p_disposition_code is not null then
    select * into v_disp from dispositions
    where code = p_disposition_code and is_active
      and (workspace_id = v_ws or workspace_id is null)
    order by (workspace_id is not null) desc limit 1;
    if v_disp.id is null then
      raise exception 'Unknown outcome %.', p_disposition_code;
    end if;
    if v_disp.requires_note and (p_note is null or btrim(p_note) = '') then
      raise exception 'This outcome needs a note.';
    end if;
  end if;
  if p_stage in ('won', 'lost') and v_disp.id is null then
    raise exception 'Pick an outcome to move a lead to Won or Lost.';
  end if;
  if p_stage in ('callback', 'appointment_set') and p_due_at is null then
    raise exception 'A date and time is needed for this stage.';
  end if;

  -- Callbacks follow the stage: leaving "callback" retires the pending ones,
  -- entering it books one for whoever owns the lead.
  if v_from = 'callback' and p_stage <> 'callback' then
    update callbacks set status = 'cancelled' where lead_id = p_lead_id and status = 'pending';
  end if;
  if p_stage = 'callback' then
    update callbacks set status = 'cancelled' where lead_id = p_lead_id and status = 'pending';
    insert into callbacks (workspace_id, lead_id, agent_id, due_at)
    values (v_ws, p_lead_id, coalesce(v_lead.assigned_to, v_uid), p_due_at);
  end if;

  update leads
  set stage = p_stage,
      appointment_at = case when p_stage = 'appointment_set' then p_due_at else appointment_at end,
      claimed_by = null,
      claimed_at = null
  where id = p_lead_id
  returning * into v_lead;

  if v_disp.sets_dnc then
    insert into suppression_list (workspace_id, phone_hash, reason, added_by)
    values (v_ws, v_lead.phone_hash, 'disposition:' || v_disp.code, v_uid)
    on conflict (workspace_id, phone_hash) do nothing;
  end if;

  if v_from is distinct from p_stage then
    insert into lead_stage_events (workspace_id, lead_id, from_stage, to_stage, disposition_id, note, due_at, actor_id)
    values (v_ws, p_lead_id, v_from, p_stage, v_disp.id, p_note, p_due_at, v_uid);
  end if;

  return v_lead;
end;
$$;
revoke execute on function move_lead_stage(uuid, text, text, text, timestamptz) from public, anon;
grant execute on function move_lead_stage(uuid, text, text, text, timestamptz) to authenticated;

-- ------------------------------------------------- logging a call outcome
-- Migration 060's record_call_attempt, now stage-aware. What changed:
--   * the outcome is looked up in the caller's workspace first, then the
--     system list (workspaces can add outcomes; see migration 126);
--   * "counts as attempt" is honoured (some outcomes don't use an attempt);
--   * "requires a date and time" is enforced;
--   * the outcome's target stage (or the workspace's override) moves the lead
--     in the same statement, with a stage-history row, and an appointment
--     outcome sets the lead's appointment time;
--   * a lead's first call moves it from New to Contacted even when the
--     outcome has no stage of its own.
-- Everything else (claim check, call-row linkage, DNC suppression, callbacks)
-- is exactly as before.
create or replace function record_call_attempt(
  p_lead_id uuid,
  p_disposition_code text,
  p_notes text default null,
  p_callback_due_at timestamptz default null
) returns calls
language plpgsql security definer set search_path = public as $$
declare
  v_agent_id uuid := auth.uid();
  v_workspace_id uuid := auth_workspace_id();
  v_lead leads;
  v_disposition dispositions;
  v_call calls;
  v_existing_call_id uuid;
  v_override text;
  v_target text;
begin
  select * into v_lead from leads where id = p_lead_id and workspace_id = v_workspace_id for update;
  if v_lead.id is null then
    raise exception 'lead not found in your workspace';
  end if;
  if v_lead.claimed_by is distinct from v_agent_id then
    raise exception 'this lead is not currently claimed by you';
  end if;

  select * into v_disposition from dispositions
  where code = p_disposition_code and is_active
    and (workspace_id = v_workspace_id or workspace_id is null)
  order by (workspace_id is not null) desc
  limit 1;
  if v_disposition.id is null then
    raise exception 'unknown disposition code %', p_disposition_code;
  end if;
  if v_disposition.requires_note and (p_notes is null or length(trim(p_notes)) = 0) then
    raise exception 'this outcome requires a note';
  end if;
  if v_disposition.requires_datetime and p_callback_due_at is null then
    raise exception 'this outcome needs a date and time';
  end if;

  select id into v_existing_call_id
  from calls
  where lead_id = p_lead_id and agent_id = v_agent_id and disposition_id is null
  order by created_at desc
  limit 1;

  if v_existing_call_id is not null then
    update calls
    set disposition_id = v_disposition.id,
        notes = p_notes,
        ended_at = coalesce(ended_at, now()),
        disposed_at = now()
    where id = v_existing_call_id
    returning * into v_call;
  else
    insert into calls (workspace_id, lead_id, campaign_id, agent_id, disposition_id, notes, ended_at, disposed_at)
    values (v_workspace_id, p_lead_id, v_lead.campaign_id, v_agent_id, v_disposition.id, p_notes, now(), now())
    returning * into v_call;
  end if;

  select target_stage_override into v_override
  from workspace_disposition_settings
  where workspace_id = v_workspace_id and disposition_id = v_disposition.id;
  v_target := coalesce(v_override, v_disposition.target_stage, case when v_lead.stage = 'new' then 'contacted' else v_lead.stage end);
  -- A finished lead stays finished unless this outcome itself ends it.
  if v_lead.stage in ('won', 'lost') and v_target not in ('won', 'lost') then
    v_target := v_lead.stage;
  end if;

  update leads
  set attempts = attempts + case when v_disposition.counts_as_attempt then 1 else 0 end,
      last_attempt_at = now(),
      claimed_by = null,
      claimed_at = null,
      stage = v_target,
      appointment_at = case
        when v_target = 'appointment_set' and p_callback_due_at is not null then p_callback_due_at
        else appointment_at
      end
  where id = p_lead_id;

  if v_target is distinct from v_lead.stage then
    insert into lead_stage_events (workspace_id, lead_id, from_stage, to_stage, disposition_id, note, due_at, actor_id)
    values (v_workspace_id, p_lead_id, v_lead.stage, v_target, v_disposition.id, p_notes, p_callback_due_at, v_agent_id);
  end if;

  if v_disposition.sets_dnc then
    insert into suppression_list (workspace_id, phone_hash, reason, added_by)
    values (v_workspace_id, v_lead.phone_hash, 'disposition:' || v_disposition.code, v_agent_id)
    on conflict (workspace_id, phone_hash) do nothing;
  end if;

  -- An appointment outcome books the appointment itself, not a callback too.
  if v_disposition.requires_followup and p_callback_due_at is not null and v_target is distinct from 'appointment_set' then
    insert into callbacks (workspace_id, lead_id, call_id, agent_id, due_at)
    values (v_workspace_id, p_lead_id, v_call.id, v_agent_id, p_callback_due_at);
  end if;

  update callbacks
  set status = 'done', call_id = v_call.id
  where lead_id = p_lead_id and agent_id = v_agent_id and status = 'pending' and call_id is null;

  return v_call;
end;
$$;
