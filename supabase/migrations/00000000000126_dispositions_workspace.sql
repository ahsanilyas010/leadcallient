-- Editable outcomes (dispositions).
--
-- Until now the 30 outcomes were one fixed list shared by every workspace.
-- They stay as the system defaults (workspace_id is null) and each workspace's
-- admin can now:
--   * add their own outcomes (workspace_id = their workspace),
--   * hide a system outcome from the picker, or send it to a different stage
--     (workspace_disposition_settings), without touching the shared row.
--
-- Each outcome now says what it does to the lead:
--   target_stage      the pipeline stage the lead moves to (null = leave it)
--   requires_datetime a date and time must be given (appointment, callback)
--   counts_as_attempt whether it uses up one of the lead's attempts
-- "Counts as a connect" stays as outcome_group (connect / conversion), which
-- every report already reads, so reports and the new setting can't disagree.

alter table dispositions
  add column if not exists workspace_id uuid references workspaces(id) on delete cascade,
  add column if not exists target_stage text
    check (target_stage is null or target_stage in ('new', 'contacted', 'callback', 'interested', 'appointment_set', 'close', 'won', 'lost')),
  add column if not exists requires_datetime boolean not null default false,
  add column if not exists counts_as_attempt boolean not null default true,
  add column if not exists email_template_id uuid references email_templates(id) on delete set null,
  add column if not exists is_active boolean not null default true;

-- The code was globally unique; it is now unique within its owner (system or
-- one workspace), so a workspace may reuse a system code only by overriding it
-- in the settings table, never by shadowing it.
alter table dispositions drop constraint if exists dispositions_code_key;
create unique index if not exists dispositions_code_scope_uq
  on dispositions (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), code);
-- A workspace outcome may not reuse a system code.
create or replace function dispositions_no_shadow() returns trigger
language plpgsql as $$
begin
  if new.workspace_id is not null and exists (select 1 from dispositions d where d.workspace_id is null and d.code = new.code) then
    raise exception 'That code is already used by a built-in outcome.';
  end if;
  return new;
end;
$$;
create trigger dispositions_no_shadow_trg before insert or update of code on dispositions
  for each row execute function dispositions_no_shadow();

-- ------------------------------------------------- stage for the 30 defaults
update dispositions set target_stage = case code
  when 'connected_interested' then 'interested'
  when 'interested_follow_up' then 'interested'
  when 'connected_callback' then 'callback'
  when 'schedule_callback' then 'callback'
  when 'appointment_set' then 'appointment_set'
  when 'connected_gatekeeper' then 'contacted'
  when 'no_answer' then 'contacted'
  when 'busy' then 'contacted'
  when 'voicemail' then 'contacted'
  when 'answering_machine' then 'contacted'
  when 'number_busy' then 'contacted'
  when 'dead_air' then 'contacted'
  when 'not_available' then 'contacted'
  when 'outside_calling_hours' then 'contacted'
  when 'email_sent_no_call' then 'contacted'
  when 'email_sent_and_called' then 'contacted'
  when 'connected_not_interested' then 'lost'
  when 'not_interested' then 'lost'
  when 'hang_up' then 'lost'
  when 'connected_dnc' then 'lost'
  when 'do_not_call' then 'lost'
  when 'connected_wrong_person' then 'lost'
  when 'wrong_person' then 'lost'
  when 'connected_wrong_number' then 'lost'
  when 'invalid_number' then 'lost'
  when 'number_disconnected' then 'lost'
  when 'language_barrier' then 'lost'
  when 'already_customer' then 'lost'
  when 'project_finished' then 'lost'
  when 'already_have_team' then 'lost'
  else target_stage
end
where workspace_id is null;

-- A booked time is required for these (the date input the dial screen already
-- shows for follow-ups). Appointments additionally set the lead's appointment.
update dispositions set requires_datetime = true
where workspace_id is null and code in ('appointment_set', 'connected_callback', 'schedule_callback');

-- ------------------------------------------- the outcomes the spec adds
-- Only the ones that don't already exist under another name: voicemail, no
-- answer, gatekeeper, wrong number, not interested and do-not-call are the
-- existing rows above. "Gone quiet, re-engage" isn't an outcome at all: it is
-- calculated from dates (lead_display_stage), so it can't be forgotten.
insert into dispositions (code, label, outcome_group, is_terminal, sets_dnc, requires_followup, requires_note, sort, target_stage, requires_datetime, counts_as_attempt) values
  ('appointment_confirmed', 'Appointment confirmed', 'conversion', false, false, false, false, 232, 'appointment_set', false, true),
  ('appointment_missed', 'Appointment missed', 'connect', false, false, false, false, 234, 'appointment_set', false, true),
  ('interested_send_info', 'Interested, send information', 'connect', false, false, false, false, 272, 'interested', false, true),
  ('interested_ready_to_close', 'Interested, ready to close', 'connect', false, false, false, false, 274, 'close', false, true),
  ('already_with_provider', 'Already with a provider', 'connect', true, false, false, false, 310, 'lost', false, true),
  ('converted_paying_client', 'Converted, paying client', 'conversion', true, false, false, false, 320, 'won', false, true)
on conflict do nothing;

-- ------------------------------------------------ hide / re-map for one workspace
create table if not exists workspace_disposition_settings (
  -- id exists for the audit trigger, which logs by id; the real key is below.
  id uuid not null default gen_random_uuid() unique,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  disposition_id uuid not null references dispositions(id) on delete cascade,
  hidden boolean not null default false,
  target_stage_override text
    check (target_stage_override is null or target_stage_override in ('new', 'contacted', 'callback', 'interested', 'appointment_set', 'close', 'won', 'lost')),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, disposition_id)
);
alter table workspace_disposition_settings enable row level security;
create policy workspace_disposition_settings_select on workspace_disposition_settings for select
  using (workspace_id = auth_workspace_id() and auth_role() <> 'lead_gen');
create policy workspace_disposition_settings_manager on workspace_disposition_settings for all
  using (workspace_id = auth_workspace_id() and is_workspace_manager())
  with check (workspace_id = auth_workspace_id() and is_workspace_manager());
create trigger workspace_disposition_settings_audit
  after insert or update or delete on workspace_disposition_settings
  for each row execute function audit_row_change('workspace_disposition_setting');

-- --------------------------------------------------------------- policies
-- Everyone but Lead gen reads the system rows and their own workspace's rows.
drop policy if exists dispositions_select on dispositions;
create policy dispositions_select on dispositions for select using (
  auth.uid() is not null and auth_role() <> 'lead_gen'
  and (workspace_id is null or workspace_id = auth_workspace_id())
);
-- Managers write only their own workspace's rows; the system rows are untouchable.
create policy dispositions_manager_insert on dispositions for insert
  with check (workspace_id is not null and workspace_id = auth_workspace_id() and is_workspace_manager());
create policy dispositions_manager_update on dispositions for update
  using (workspace_id is not null and workspace_id = auth_workspace_id() and is_workspace_manager())
  with check (workspace_id is not null and workspace_id = auth_workspace_id() and is_workspace_manager());
create policy dispositions_manager_delete on dispositions for delete
  using (workspace_id is not null and workspace_id = auth_workspace_id() and is_workspace_manager());
create trigger dispositions_audit
  after insert or update or delete on dispositions
  for each row execute function audit_row_change('disposition');
