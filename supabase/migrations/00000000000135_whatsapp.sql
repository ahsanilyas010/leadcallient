-- Migration 135: WhatsApp — several numbers per company, one shared inbox.
--
-- Apply this file directly in the SQL editor after rehearsing it in a
-- transaction (see migration 125: do not run `supabase db push` until the
-- migration ledger is reconciled).
-- Companion rollback file: supabase/migrations_undo/00000000000135_undo.sql
--
-- Shape:
--   whatsapp_connections  one Meta business account + app (token, app secret)
--   whatsapp_numbers      the phone numbers under it, labelled by an admin
--   whatsapp_number_*     which campaigns / agents may use a number
--   whatsapp_conversations one chat = one of our numbers + one customer
--   whatsapp_messages     both directions
--   whatsapp_opt_outs     people who replied STOP (all of a company's numbers)
--   whatsapp_opens        "click to chat" opens from a lead card
--
-- Everything is written by the service role (webhook and server actions);
-- signed-in people only ever read, through the policies below.

create table if not exists whatsapp_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  waba_id text not null,
  status text not null default 'disconnected' check (status in ('disconnected', 'connected', 'error')),
  token_secret_id uuid,
  app_secret_id uuid,
  -- Typed into Meta's webhook form. Only proves the address is ours; incoming
  -- messages are authenticated with the app secret.
  verify_token text not null,
  webhook_verified_at timestamptz,
  verified_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, waba_id)
);

create table if not exists whatsapp_numbers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  connection_id uuid not null references whatsapp_connections(id) on delete cascade,
  phone_number_id text not null,
  display_phone text not null,
  verified_name text,
  label text not null,
  quality_rating text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, phone_number_id)
);
create index if not exists whatsapp_numbers_workspace_idx on whatsapp_numbers (workspace_id);

create table if not exists whatsapp_number_campaigns (
  number_id uuid not null references whatsapp_numbers(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  primary key (number_id, campaign_id)
);
create index if not exists whatsapp_number_campaigns_campaign_idx on whatsapp_number_campaigns (campaign_id);

create table if not exists whatsapp_number_agents (
  number_id uuid not null references whatsapp_numbers(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  primary key (number_id, user_id)
);
create index if not exists whatsapp_number_agents_user_idx on whatsapp_number_agents (user_id);

create table if not exists whatsapp_conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  number_id uuid not null references whatsapp_numbers(id) on delete cascade,
  -- WhatsApp may hide the phone number of people who use a username, so a
  -- customer is known by a phone, by Meta's own user id, or by both.
  contact_phone text,
  contact_phone_hash text,
  contact_user_id text,
  contact_name text,
  -- Deleting a lead for good (or erasing a person) deletes the chat too.
  lead_id uuid references leads(id) on delete cascade,
  last_message_at timestamptz not null default now(),
  last_inbound_at timestamptz,
  last_preview text,
  last_direction text check (last_direction in ('in', 'out')),
  unread_count int not null default 0,
  created_at timestamptz not null default now(),
  check (contact_phone is not null or contact_user_id is not null)
);
create unique index if not exists whatsapp_conversations_phone_idx
  on whatsapp_conversations (number_id, contact_phone_hash) where contact_phone_hash is not null;
create unique index if not exists whatsapp_conversations_user_idx
  on whatsapp_conversations (number_id, contact_user_id) where contact_user_id is not null;
create index if not exists whatsapp_conversations_recent_idx on whatsapp_conversations (workspace_id, last_message_at desc);
create index if not exists whatsapp_conversations_lead_idx on whatsapp_conversations (lead_id);

create table if not exists whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  conversation_id uuid not null references whatsapp_conversations(id) on delete cascade,
  number_id uuid not null references whatsapp_numbers(id) on delete cascade,
  wamid text,
  direction text not null check (direction in ('in', 'out')),
  type text not null default 'text',
  body text,
  media_id text,
  media_mime text,
  media_name text,
  status text not null default 'received' check (status in ('received', 'queued', 'sent', 'delivered', 'read', 'failed')),
  error text,
  sent_by uuid references auth.users(id) on delete set null,
  -- Account ids Meta sends with each message, kept for its account changes.
  meta jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index if not exists whatsapp_messages_wamid_idx on whatsapp_messages (number_id, wamid) where wamid is not null;
create index if not exists whatsapp_messages_conversation_idx on whatsapp_messages (conversation_id, occurred_at desc);

create table if not exists whatsapp_opt_outs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  phone_hash text,
  contact_user_id text,
  created_at timestamptz not null default now(),
  check (phone_hash is not null or contact_user_id is not null)
);
create index if not exists whatsapp_opt_outs_phone_idx on whatsapp_opt_outs (workspace_id, phone_hash);
create index if not exists whatsapp_opt_outs_user_idx on whatsapp_opt_outs (workspace_id, contact_user_id);

create table if not exists whatsapp_opens (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  opened_at timestamptz not null default now()
);
create index if not exists whatsapp_opens_lead_idx on whatsapp_opens (lead_id, opened_at desc);

drop trigger if exists whatsapp_connections_set_updated_at on whatsapp_connections;
create trigger whatsapp_connections_set_updated_at before update on whatsapp_connections
  for each row execute function set_updated_at();
drop trigger if exists whatsapp_numbers_set_updated_at on whatsapp_numbers;
create trigger whatsapp_numbers_set_updated_at before update on whatsapp_numbers
  for each row execute function set_updated_at();

-- When leads are merged, the chat follows the kept lead. Without this the
-- merged-away lead's later purge from the trash would delete the chat.
create or replace function whatsapp_follow_merge() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.trash_meta ? 'merged_into'
     and (new.trash_meta ->> 'merged_into') is distinct from (coalesce(old.trash_meta, '{}'::jsonb) ->> 'merged_into') then
    update whatsapp_conversations set lead_id = (new.trash_meta ->> 'merged_into')::uuid where lead_id = new.id;
    update whatsapp_opens set lead_id = (new.trash_meta ->> 'merged_into')::uuid where lead_id = new.id;
  end if;
  return null;
end;
$$;
drop trigger if exists leads_whatsapp_follow_merge on leads;
create trigger leads_whatsapp_follow_merge after update of trash_meta on leads
  for each row execute function whatsapp_follow_merge();

-- ------------------------------------------------------------ access

-- Numbers the signed-in person may use: managers and team leads all of them,
-- agents the ones given to them or to one of their campaigns.
create or replace function my_whatsapp_number_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select n.id from whatsapp_numbers n
  where n.workspace_id = auth_workspace_id()
    and (
      auth_role() in ('super_admin', 'ops_manager', 'team_lead')
      or (
        auth_role() = 'agent' and n.is_active and (
          exists (select 1 from whatsapp_number_agents a where a.number_id = n.id and a.user_id = auth.uid())
          or exists (select 1 from whatsapp_number_campaigns c
                     where c.number_id = n.id and c.campaign_id in (select my_campaign_ids()))
        )
      )
    )
$$;

alter table whatsapp_connections enable row level security;
alter table whatsapp_numbers enable row level security;
alter table whatsapp_number_campaigns enable row level security;
alter table whatsapp_number_agents enable row level security;
alter table whatsapp_conversations enable row level security;
alter table whatsapp_messages enable row level security;
alter table whatsapp_opt_outs enable row level security;
alter table whatsapp_opens enable row level security;

drop policy if exists whatsapp_connections_select on whatsapp_connections;
create policy whatsapp_connections_select on whatsapp_connections for select using (
  workspace_id = auth_workspace_id() and is_workspace_manager()
);
drop policy if exists whatsapp_numbers_select on whatsapp_numbers;
create policy whatsapp_numbers_select on whatsapp_numbers for select using (id in (select my_whatsapp_number_ids()));
drop policy if exists whatsapp_number_campaigns_select on whatsapp_number_campaigns;
create policy whatsapp_number_campaigns_select on whatsapp_number_campaigns for select using (
  workspace_id = auth_workspace_id() and is_workspace_manager()
);
drop policy if exists whatsapp_number_agents_select on whatsapp_number_agents;
create policy whatsapp_number_agents_select on whatsapp_number_agents for select using (
  workspace_id = auth_workspace_id() and is_workspace_manager()
);
drop policy if exists whatsapp_conversations_select on whatsapp_conversations;
create policy whatsapp_conversations_select on whatsapp_conversations for select using (number_id in (select my_whatsapp_number_ids()));
drop policy if exists whatsapp_messages_select on whatsapp_messages;
create policy whatsapp_messages_select on whatsapp_messages for select using (number_id in (select my_whatsapp_number_ids()));
drop policy if exists whatsapp_opens_select on whatsapp_opens;
create policy whatsapp_opens_select on whatsapp_opens for select using (
  workspace_id = auth_workspace_id() and (is_workspace_manager() or user_id = auth.uid())
);
-- whatsapp_opt_outs: no policy, so only the service role reads it.

revoke all on whatsapp_connections, whatsapp_numbers, whatsapp_number_campaigns, whatsapp_number_agents,
  whatsapp_conversations, whatsapp_messages, whatsapp_opt_outs, whatsapp_opens from anon, authenticated;
grant select on whatsapp_numbers, whatsapp_number_campaigns, whatsapp_number_agents,
  whatsapp_conversations, whatsapp_messages, whatsapp_opens to authenticated;
-- Never the secret ids.
grant select (id, workspace_id, waba_id, status, verify_token, webhook_verified_at, verified_at, last_error, created_at, updated_at)
  on whatsapp_connections to authenticated;
grant all on whatsapp_connections, whatsapp_numbers, whatsapp_number_campaigns, whatsapp_number_agents,
  whatsapp_conversations, whatsapp_messages, whatsapp_opt_outs, whatsapp_opens to service_role;

-- ------------------------------------------------------------ secrets

create or replace function set_whatsapp_secrets(p_connection_id uuid, p_token text, p_app_secret text) returns void
language plpgsql security definer set search_path = public as $$
declare
  c whatsapp_connections;
  v_token uuid;
  v_app uuid;
begin
  if coalesce(btrim(p_token), '') = '' or coalesce(btrim(p_app_secret), '') = '' then
    raise exception 'The access token and app secret are both required';
  end if;
  select * into c from whatsapp_connections where id = p_connection_id for update;
  if c.id is null then
    raise exception 'WhatsApp connection not found';
  end if;
  v_token := c.token_secret_id;
  v_app := c.app_secret_id;
  if v_token is null then
    v_token := vault.create_secret(p_token, 'whatsapp_token_' || c.id);
  else
    perform vault.update_secret(v_token, p_token);
  end if;
  if v_app is null then
    v_app := vault.create_secret(p_app_secret, 'whatsapp_app_secret_' || c.id);
  else
    perform vault.update_secret(v_app, p_app_secret);
  end if;
  update whatsapp_connections set token_secret_id = v_token, app_secret_id = v_app where id = c.id;
end;
$$;

create or replace function get_whatsapp_secrets(p_connection_id uuid) returns table (access_token text, app_secret text)
language sql security definer set search_path = public as $$
  select t.decrypted_secret, a.decrypted_secret
  from whatsapp_connections c
  join vault.decrypted_secrets t on t.id = c.token_secret_id
  join vault.decrypted_secrets a on a.id = c.app_secret_id
  where c.id = p_connection_id
$$;

-- Disconnect: forget the secrets, keep the numbers and chat history.
create or replace function clear_whatsapp_secrets(p_connection_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update whatsapp_connections
  set token_secret_id = null, app_secret_id = null, status = 'disconnected', verified_at = null, last_error = null
  where id = p_connection_id;
  delete from vault.secrets
  where name in ('whatsapp_token_' || p_connection_id, 'whatsapp_app_secret_' || p_connection_id);
end;
$$;

-- ------------------------------------------------------------ messages

-- True when nothing may be sent to this person: they replied STOP to any of
-- the company's numbers, or they are on the do-not-contact list.
create or replace function whatsapp_is_blocked(p_workspace_id uuid, p_phone_hash text, p_user_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from whatsapp_opt_outs o
    where o.workspace_id = p_workspace_id
      and ((p_phone_hash is not null and o.phone_hash = p_phone_hash)
        or (p_user_id is not null and o.contact_user_id = p_user_id))
  ) or exists (
    select 1 from suppression_list s
    where s.workspace_id = p_workspace_id and p_phone_hash is not null and s.phone_hash = p_phone_hash
  )
$$;

-- Stores one incoming message. Meta redelivers, so a message already stored
-- is ignored. Returns the conversation id, or null when nothing was stored.
create or replace function whatsapp_record_inbound(
  p_connection_id uuid,
  p_phone_number_id text,
  p_wamid text,
  p_from_phone text,
  p_from_user_id text,
  p_name text,
  p_type text,
  p_body text,
  p_media_id text,
  p_media_mime text,
  p_media_name text,
  p_occurred_at timestamptz,
  p_meta jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  n whatsapp_numbers;
  c whatsapp_conversations;
  v_phone text := nullif(btrim(coalesce(p_from_phone, '')), '');
  v_user text := nullif(btrim(coalesce(p_from_user_id, '')), '');
  v_hash text;
  v_lead uuid;
  v_word text := upper(btrim(coalesce(p_body, ''), E' \t\r\n.!'));
begin
  if v_phone is null and v_user is null then
    return null;
  end if;
  if v_phone is not null then
    v_hash := compute_phone_hash(v_phone);
  end if;

  -- Locking the number makes its messages arrive one at a time, so two first
  -- messages from one person can't create two chats.
  select * into n from whatsapp_numbers
  where connection_id = p_connection_id and phone_number_id = p_phone_number_id for update;
  if n.id is null then
    return null;
  end if;
  if exists (select 1 from whatsapp_messages m where m.number_id = n.id and m.wamid = p_wamid) then
    return null;
  end if;

  select * into c from whatsapp_conversations w
  where w.number_id = n.id
    and ((v_hash is not null and w.contact_phone_hash = v_hash) or (v_user is not null and w.contact_user_id = v_user))
  order by (v_hash is not null and w.contact_phone_hash is not distinct from v_hash) desc
  limit 1;

  -- Match a lead by phone: first one in this number's campaigns, then the
  -- newest.
  if c.lead_id is null and v_hash is not null then
    select l.id into v_lead from leads l
    where l.workspace_id = n.workspace_id and l.phone_hash = v_hash and l.deleted_at is null
    order by (l.campaign_id in (select nc.campaign_id from whatsapp_number_campaigns nc where nc.number_id = n.id)) desc nulls last,
             l.created_at desc
    limit 1;
  end if;

  if c.id is null then
    insert into whatsapp_conversations (workspace_id, number_id, contact_phone, contact_phone_hash, contact_user_id, contact_name, lead_id,
      last_message_at, last_inbound_at, last_preview, last_direction, unread_count)
    values (n.workspace_id, n.id, v_phone, v_hash, v_user, nullif(btrim(coalesce(p_name, '')), ''), v_lead,
      p_occurred_at, p_occurred_at, left(coalesce(p_body, '[' || p_type || ']'), 140), 'in', 1)
    returning * into c;
  else
    update whatsapp_conversations w set
      contact_phone = case when w.contact_phone is null and not exists (
          select 1 from whatsapp_conversations o where o.number_id = n.id and o.contact_phone_hash = v_hash) then v_phone else w.contact_phone end,
      contact_phone_hash = case when w.contact_phone_hash is null and not exists (
          select 1 from whatsapp_conversations o where o.number_id = n.id and o.contact_phone_hash = v_hash) then v_hash else w.contact_phone_hash end,
      contact_user_id = case when w.contact_user_id is null and not exists (
          select 1 from whatsapp_conversations o where o.number_id = n.id and o.contact_user_id = v_user) then v_user else w.contact_user_id end,
      contact_name = coalesce(nullif(btrim(coalesce(p_name, '')), ''), w.contact_name),
      lead_id = coalesce(w.lead_id, v_lead),
      -- Meta can deliver out of order: only a newer message moves the preview.
      last_preview = case when p_occurred_at >= w.last_message_at then left(coalesce(p_body, '[' || p_type || ']'), 140) else w.last_preview end,
      last_direction = case when p_occurred_at >= w.last_message_at then 'in' else w.last_direction end,
      last_message_at = greatest(w.last_message_at, p_occurred_at),
      last_inbound_at = greatest(coalesce(w.last_inbound_at, p_occurred_at), p_occurred_at),
      unread_count = w.unread_count + 1
    where w.id = c.id
    returning * into c;
  end if;

  insert into whatsapp_messages (workspace_id, conversation_id, number_id, wamid, direction, type, body, media_id, media_mime, media_name, status, meta, occurred_at)
  values (n.workspace_id, c.id, n.id, p_wamid, 'in', coalesce(p_type, 'unknown'), p_body, p_media_id, p_media_mime, p_media_name, 'received',
    coalesce(p_meta, '{}'::jsonb), p_occurred_at);

  if v_word in ('STOP', 'STOP ALL', 'UNSUBSCRIBE') then
    if not exists (
      select 1 from whatsapp_opt_outs o where o.workspace_id = n.workspace_id
        and ((c.contact_phone_hash is not null and o.phone_hash = c.contact_phone_hash)
          or (c.contact_user_id is not null and o.contact_user_id = c.contact_user_id))
    ) then
      insert into whatsapp_opt_outs (workspace_id, phone_hash, contact_user_id)
      values (n.workspace_id, c.contact_phone_hash, c.contact_user_id);
    end if;
  elsif v_word = 'START' then
    delete from whatsapp_opt_outs o where o.workspace_id = n.workspace_id
      and ((c.contact_phone_hash is not null and o.phone_hash = c.contact_phone_hash)
        or (c.contact_user_id is not null and o.contact_user_id = c.contact_user_id));
  end if;

  return c.id;
end;
$$;

-- Moves a sent message forward (sent, delivered, read) or marks it failed.
-- p_message_id is our own id, which Meta echoes back; it covers a status that
-- arrives before the send call has saved Meta's id. Never moves backwards.
create or replace function whatsapp_record_status(
  p_connection_id uuid,
  p_phone_number_id text,
  p_wamid text,
  p_message_id uuid,
  p_status text,
  p_error text default null
) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if p_status not in ('sent', 'delivered', 'read', 'failed') then
    return false;
  end if;
  update whatsapp_messages m set
    wamid = coalesce(m.wamid, p_wamid),
    status = p_status,
    error = case when p_status = 'failed' then p_error else null end
  from whatsapp_numbers n
  where n.id = m.number_id and n.connection_id = p_connection_id and n.phone_number_id = p_phone_number_id
    and m.direction = 'out'
    and (m.wamid = p_wamid or (m.wamid is null and m.id = p_message_id))
    and (
      (p_status = 'failed' and m.status in ('queued', 'sent'))
      or (p_status <> 'failed'
        and array_position(array['queued', 'failed', 'sent', 'delivered', 'read'], p_status)
          > array_position(array['queued', 'failed', 'sent', 'delivered', 'read'], m.status))
    )
  returning m.id into v_id;
  return v_id is not null;
end;
$$;

-- Queues a reply. Checked again here, in one step with the insert: the 24-hour
-- window, opt-outs, and that the number is still connected.
create or replace function whatsapp_queue_reply(p_conversation_id uuid, p_user_id uuid, p_body text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  c whatsapp_conversations;
  v_id uuid;
begin
  select * into c from whatsapp_conversations where id = p_conversation_id for update;
  if c.id is null then
    raise exception 'Chat not found.';
  end if;
  if not exists (
    select 1 from whatsapp_numbers n join whatsapp_connections k on k.id = n.connection_id
    where n.id = c.number_id and n.is_active and k.status = 'connected'
  ) then
    raise exception 'This WhatsApp number is not connected.';
  end if;
  if whatsapp_is_blocked(c.workspace_id, c.contact_phone_hash, c.contact_user_id) then
    raise exception 'This person has asked not to be contacted.';
  end if;
  if c.last_inbound_at is null or c.last_inbound_at < now() - interval '24 hours' then
    raise exception 'More than 24 hours have passed since their last message, so WhatsApp does not allow a free reply.';
  end if;
  insert into whatsapp_messages (workspace_id, conversation_id, number_id, direction, type, body, status, sent_by)
  values (c.workspace_id, c.id, c.number_id, 'out', 'text', p_body, 'queued', p_user_id)
  returning id into v_id;
  update whatsapp_conversations set last_message_at = now(), last_preview = left(p_body, 140), last_direction = 'out', unread_count = 0
  where id = c.id;
  return v_id;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'set_whatsapp_secrets(uuid, text, text)', 'get_whatsapp_secrets(uuid)', 'clear_whatsapp_secrets(uuid)',
    'whatsapp_is_blocked(uuid, text, text)',
    'whatsapp_record_inbound(uuid, text, text, text, text, text, text, text, text, text, text, timestamptz, jsonb)',
    'whatsapp_record_status(uuid, text, text, uuid, text, text)', 'whatsapp_queue_reply(uuid, uuid, text)',
    'whatsapp_follow_merge()'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
revoke execute on function my_whatsapp_number_ids() from public, anon;
grant execute on function my_whatsapp_number_ids() to authenticated, service_role;

-- The inbox updates live. Row-level security applies to these events too.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'whatsapp_conversations') then
      alter publication supabase_realtime add table whatsapp_conversations;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'whatsapp_messages') then
      alter publication supabase_realtime add table whatsapp_messages;
    end if;
  end if;
end $$;
