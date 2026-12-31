-- Proof for migration 135, run against a throwaway Postgres that has the
-- repo's migrations. Everything happens in one transaction and is rolled back.
--   psql -v ON_ERROR_STOP=1 -f scripts/sql/whatsapp-proof.sql
begin;
create function pg_temp.ok(p boolean, m text) returns void language plpgsql as $$
begin if p is not true then raise exception 'FAILED: %', m; end if; raise notice 'ok  %', m; end $$;
create function pg_temp.fails(q text, want text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    perform pg_temp.ok(sqlerrm ilike '%' || want || '%', 'refused: ' || want || ' (' || sqlerrm || ')'); return;
  end;
  raise exception 'FAILED: expected refusal "%"', want;
end $$;

insert into auth.users(id, email) select ('00000000-0000-0000-0000-00000000000' || i)::uuid, 'u' || i || '@example.test' from generate_series(1, 5) i;
insert into workspaces(id, name, slug) values ('10000000-0000-0000-0000-000000000001', 'A', 'wa-proof-a'), ('10000000-0000-0000-0000-000000000002', 'B', 'wa-proof-b');
insert into profiles(id, workspace_id, email, full_name, role) values
 ('00000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'u1@example.test', 'Admin A', 'super_admin'),
 ('00000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'u2@example.test', 'Campaign agent', 'agent'),
 ('00000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 'u3@example.test', 'Direct agent', 'agent'),
 ('00000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', 'u4@example.test', 'Other agent', 'agent'),
 ('00000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000002', 'u5@example.test', 'Admin B', 'super_admin');
insert into campaigns(id, workspace_id, name) values
 ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'UK'),
 ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'PK');
insert into campaign_assignments(workspace_id, campaign_id, user_id) values ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002');
insert into leads(id, workspace_id, campaign_id, phone_e164, full_name, source, created_at) values
 ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '+447700900001', 'Lead UK', 'manual', now() - interval '2 days'),
 ('30000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', '+447700900001', 'Same person, PK', 'manual', now());

insert into whatsapp_connections(id, workspace_id, waba_id, status, verify_token) values
 ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'W1', 'connected', 'v1'),
 ('40000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'W2', 'connected', 'v2');
insert into whatsapp_numbers(id, workspace_id, connection_id, phone_number_id, display_phone, label) values
 ('50000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 'P1', '+44 1', 'UK sales'),
 ('50000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 'P2', '+92 2', 'PK sales'),
 ('50000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000002', 'P3', '+1 3', 'B');
insert into whatsapp_number_campaigns(number_id, campaign_id, workspace_id) values ('50000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001');
insert into whatsapp_number_agents(number_id, user_id, workspace_id) values ('50000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001');

create function pg_temp.inb(pn text, wamid text, phone text, uid text, body text, at timestamptz default now()) returns uuid language sql as $$
  select whatsapp_record_inbound('40000000-0000-0000-0000-000000000001', pn, wamid, phone, uid, 'Sam', 'text', body, null, null, null, at) $$;

-- secrets
select set_whatsapp_secrets('40000000-0000-0000-0000-000000000001', 'tok', 'app');
select set_whatsapp_secrets('40000000-0000-0000-0000-000000000001', 'tok2', 'app2');
select pg_temp.ok((select access_token = 'tok2' and app_secret = 'app2' from get_whatsapp_secrets('40000000-0000-0000-0000-000000000001')), 'secrets saved and replaced');

-- incoming
select pg_temp.ok(pg_temp.inb('P1', 'm1', '+447700900001', 'U1', 'Hello') is not null, 'first message stored');
select pg_temp.ok(pg_temp.inb('P1', 'm1', '+447700900001', 'U1', 'Hello') is null, 'redelivered message ignored');
select pg_temp.ok(pg_temp.inb('P3', 'mx', '+447700900001', 'U1', 'x') is null, 'number of another connection ignored');
select pg_temp.ok((select lead_id = '30000000-0000-0000-0000-000000000001' and unread_count = 1 from whatsapp_conversations where number_id = '50000000-0000-0000-0000-000000000001'), 'matched the lead in the number''s campaign, not the newest one');
select pg_temp.ok(pg_temp.inb('P1', 'm2', null, 'U1', 'No phone now') = (select id from whatsapp_conversations where contact_user_id = 'U1' and number_id = '50000000-0000-0000-0000-000000000001'), 'hidden phone number stays in the same chat');
select pg_temp.ok(pg_temp.inb('P1', 'm0', '+447700900001', 'U1', 'Late', now() - interval '1 hour') is not null, 'late delivery stored');
select pg_temp.ok((select last_preview = 'No phone now' from whatsapp_conversations where contact_user_id = 'U1'), 'late delivery does not change the preview');
select pg_temp.inb('P2', 'm3', '+447700900001', 'U1', 'Other number');
select pg_temp.ok((select count(*) = 2 from whatsapp_conversations), 'same customer, second number: separate chat');
select pg_temp.inb('P2', 'm4', null, 'U9', 'Stranger');
select pg_temp.ok((select lead_id is null from whatsapp_conversations where contact_user_id = 'U9'), 'unknown sender waits without a lead');

-- replies
create temp table t as select whatsapp_queue_reply((select id from whatsapp_conversations where contact_user_id = 'U1' and number_id = '50000000-0000-0000-0000-000000000001'), '00000000-0000-0000-0000-000000000002', 'Hi') id;
select pg_temp.ok(whatsapp_record_status('40000000-0000-0000-0000-000000000001', 'P1', 'w1', (select id from t), 'delivered'), 'early status finds the message by our id');
select pg_temp.ok(not whatsapp_record_status('40000000-0000-0000-0000-000000000001', 'P1', 'w1', null, 'sent'), 'status never moves back');
select pg_temp.ok(not whatsapp_record_status('40000000-0000-0000-0000-000000000002', 'P1', 'w1', null, 'read'), 'another company can''t change a status');
select pg_temp.ok(whatsapp_record_status('40000000-0000-0000-0000-000000000001', 'P1', 'w1', null, 'read'), 'read');
update whatsapp_conversations set last_inbound_at = now() - interval '25 hours' where contact_user_id = 'U9';
select pg_temp.fails($q$select whatsapp_queue_reply((select id from whatsapp_conversations where contact_user_id = 'U9'), null, 'x')$q$, '24 hours');
select pg_temp.inb('P2', 'm5', '+447700900001', 'U1', 'stop.');
select pg_temp.fails($q$select whatsapp_queue_reply((select id from whatsapp_conversations where contact_user_id = 'U1' and number_id = '50000000-0000-0000-0000-000000000001'), null, 'x')$q$, 'asked not to be contacted');
select pg_temp.inb('P2', 'm6', '+447700900001', 'U1', 'START');
select pg_temp.ok(not whatsapp_is_blocked('10000000-0000-0000-0000-000000000001', compute_phone_hash('+447700900001'), 'U1'), 'START lifts STOP');
insert into suppression_list(workspace_id, phone_hash, reason) values ('10000000-0000-0000-0000-000000000001', compute_phone_hash('+447700900001'), 'manual');
select pg_temp.ok(whatsapp_is_blocked('10000000-0000-0000-0000-000000000001', compute_phone_hash('+447700900001'), null), 'do-not-contact list blocks WhatsApp too');

-- who sees what
create function pg_temp.seen(u text) returns text language plpgsql as $$
declare r text; begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000' || u, true);
  set local role authenticated;
  select (select count(*) from whatsapp_numbers) || '/' || (select count(*) from whatsapp_conversations) || '/' || (select count(*) from whatsapp_messages) into r;
  reset role; return r; end $$;
select pg_temp.ok(pg_temp.seen('1') = '2/3/8', 'admin sees both numbers and every chat ' || pg_temp.seen('1'));
select pg_temp.ok(pg_temp.seen('2') = '1/1/4', 'campaign agent sees the campaign''s number only ' || pg_temp.seen('2'));
select pg_temp.ok(pg_temp.seen('3') = '1/2/4', 'direct agent sees their number only ' || pg_temp.seen('3'));
select pg_temp.ok(pg_temp.seen('4') = '0/0/0', 'other agent sees nothing');
select pg_temp.ok(pg_temp.seen('5') = '1/0/0', 'another company sees only its own');
set local role authenticated;
select pg_temp.fails('select token_secret_id from whatsapp_connections', 'permission denied');
select pg_temp.fails('update whatsapp_messages set body = ''x''', 'permission denied');
select pg_temp.fails('select * from whatsapp_opt_outs', 'permission denied');
select pg_temp.fails('select * from get_whatsapp_secrets(''40000000-0000-0000-0000-000000000001'')', 'permission denied');
select pg_temp.fails('select whatsapp_queue_reply(gen_random_uuid(), null, ''x'')', 'permission denied');
reset role;

-- leads
update leads set trash_meta = '{"merged_into":"30000000-0000-0000-0000-000000000002"}' where id = '30000000-0000-0000-0000-000000000001';
delete from leads where id = '30000000-0000-0000-0000-000000000001';
select pg_temp.ok((select count(*) = 3 from whatsapp_conversations), 'chat survives purging a merged-away lead');
delete from leads where id = '30000000-0000-0000-0000-000000000002';
select pg_temp.ok((select count(*) = 1 from whatsapp_conversations), 'deleting a lead for good deletes its chats');

select clear_whatsapp_secrets('40000000-0000-0000-0000-000000000001');
select pg_temp.ok(not exists (select 1 from vault.secrets where name like 'whatsapp%') and (select count(*) = 1 from whatsapp_conversations), 'disconnect forgets the keys and keeps the chats');
rollback;
