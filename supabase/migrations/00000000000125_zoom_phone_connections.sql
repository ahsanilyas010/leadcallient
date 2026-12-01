-- Role-scoped Zoom Phone connections.
--
-- Until now Zoom was set up once per workspace. A Lead Gen Caller needs a
-- phone line of their own: an admin sets up a connection for the role (and can
-- narrow it to one team or one campaign), with its own caller ID(s). Each
-- agent still signs in to Zoom inside the embedded dial pad; the browser then
-- reports that dial pad's state (ready / sign-in / unavailable) so admins can
-- see connection health and a dead connection can switch the dial button off
-- with a reason instead of failing silently.
--
-- No secret is stored here: calls are placed by the agent's own signed-in
-- Zoom session, never by a server-side credential.

create table if not exists zoom_phone_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  role app_role not null default 'lead_gen_caller' check (role = 'lead_gen_caller'),
  team_id uuid references teams(id) on delete cascade,
  campaign_id uuid references campaigns(id) on delete cascade,
  -- The Zoom account these numbers belong to (a label for admins, not a secret).
  zoom_account_label text check (zoom_account_label is null or length(zoom_account_label) <= 120),
  caller_ids text[] not null default '{}',
  default_caller_id text,
  enabled boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint zpc_caller_ids_e164 check (array_to_string(caller_ids, ',') ~ '^(\+[1-9][0-9]{6,14}(,|$))*$'),
  constraint zpc_default_in_list check (default_caller_id is null or default_caller_id = any (caller_ids))
);

-- One connection per (role, team, campaign) scope.
create unique index if not exists zoom_phone_connections_scope_uq
  on zoom_phone_connections (
    workspace_id, role,
    coalesce(team_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(campaign_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

alter table zoom_phone_connections enable row level security;
create policy zoom_phone_connections_manager on zoom_phone_connections for all
  using (workspace_id = auth_workspace_id() and is_workspace_manager())
  with check (workspace_id = auth_workspace_id() and is_workspace_manager());

create trigger zoom_phone_connections_audit
  after insert or update or delete on zoom_phone_connections
  for each row execute function audit_row_change('zoom_phone_connection');

-- What each person's embedded dial pad last reported.
create table if not exists zoom_phone_agent_sessions (
  profile_id uuid primary key references profiles(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  connection_id uuid references zoom_phone_connections(id) on delete set null,
  embed_status text not null check (embed_status in ('ready', 'sign-in', 'unavailable', 'on-call', 'loading', 'idle')),
  last_error text check (last_error is null or length(last_error) <= 300),
  last_seen_at timestamptz not null default now()
);
alter table zoom_phone_agent_sessions enable row level security;
create policy zoom_phone_agent_sessions_manager on zoom_phone_agent_sessions for select
  using (workspace_id = auth_workspace_id() and is_workspace_manager());
-- No insert/update policy: the browser writes through report_phone_status().

-- ------------------------------------------------------------ resolve
-- The connection that applies to the signed-in person for a campaign: the
-- most specific match wins (campaign, then team, then the whole role).
-- Only roles that have connections get a row; everyone else keeps dialing
-- the way they always have.
create or replace function resolve_phone_connection(p_campaign_id uuid default null)
returns table (connection_id uuid, name text, caller_ids text[], default_caller_id text, scope text)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.caller_ids, c.default_caller_id,
         case when c.campaign_id is not null then 'campaign' when c.team_id is not null then 'team' else 'role' end
  from zoom_phone_connections c
  where c.workspace_id = auth_workspace_id()
    and c.enabled
    and c.role = auth_role()
    and (c.campaign_id is null or c.campaign_id = p_campaign_id)
    and (c.team_id is null or c.team_id = my_team_id())
  order by (c.campaign_id is not null) desc, (c.team_id is not null) desc
  limit 1
$$;
revoke execute on function resolve_phone_connection(uuid) from public, anon;
grant execute on function resolve_phone_connection(uuid) to authenticated;

-- ---------------------------------------------------------- heartbeat
create or replace function report_phone_status(p_status text, p_error text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_conn uuid;
begin
  if auth.uid() is null or auth_workspace_id() is null then
    raise exception 'Not signed in.';
  end if;
  if auth_role() not in ('super_admin', 'ops_manager', 'team_lead', 'agent', 'qa_analyst', 'lead_gen_caller') then
    return;
  end if;
  if p_status not in ('ready', 'sign-in', 'unavailable', 'on-call', 'loading', 'idle') then
    raise exception 'Unknown phone status.';
  end if;
  select connection_id into v_conn from resolve_phone_connection(null);
  insert into zoom_phone_agent_sessions (profile_id, workspace_id, connection_id, embed_status, last_error, last_seen_at)
  values (auth.uid(), auth_workspace_id(), v_conn, p_status, left(p_error, 300), now())
  on conflict (profile_id) do update
    set connection_id = excluded.connection_id,
        embed_status = excluded.embed_status,
        last_error = excluded.last_error,
        last_seen_at = now();
end;
$$;
revoke execute on function report_phone_status(text, text) from public, anon;
grant execute on function report_phone_status(text, text) to authenticated;

-- ------------------------------------------------------------- health
-- For admins: per connection, how many people of that role are on it and what
-- their dial pads last said (only reports from the last 10 minutes count).
create or replace function phone_connection_health()
returns table (
  connection_id uuid,
  agents_total int,
  agents_ready int,
  agents_sign_in int,
  agents_unavailable int,
  last_seen_at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_workspace_manager() then
    raise exception 'Managers only.' using errcode = '42501';
  end if;
  return query
  select c.id,
         count(p.id)::int,
         count(s.profile_id) filter (where s.embed_status in ('ready', 'on-call') and s.last_seen_at > now() - interval '10 minutes')::int,
         count(s.profile_id) filter (where s.embed_status = 'sign-in' and s.last_seen_at > now() - interval '10 minutes')::int,
         count(s.profile_id) filter (where s.embed_status = 'unavailable' and s.last_seen_at > now() - interval '10 minutes')::int,
         max(s.last_seen_at)
  from zoom_phone_connections c
  left join profiles p on p.workspace_id = c.workspace_id and p.role = c.role and p.is_active
       and (c.team_id is null or p.team_id = c.team_id)
  left join zoom_phone_agent_sessions s on s.profile_id = p.id
  where c.workspace_id = auth_workspace_id()
  group by c.id;
end;
$$;
revoke execute on function phone_connection_health() from public, anon;
grant execute on function phone_connection_health() to authenticated;

-- ------------------------------------------------------------ has a line
-- True when at least one enabled phone line applies to the signed-in person
-- (role-wide, their team, or any campaign). Checked before a lead is claimed
-- so a caller with no line never leaves a lead claimed for nothing.
create or replace function has_phone_line() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from zoom_phone_connections c
    where c.workspace_id = auth_workspace_id()
      and c.enabled
      and c.role = auth_role()
      and (c.team_id is null or c.team_id = my_team_id())
  )
$$;
revoke execute on function has_phone_line() from public, anon;
grant execute on function has_phone_line() to authenticated;
