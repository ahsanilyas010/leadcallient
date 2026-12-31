-- Rollback for migration 00000000000135_whatsapp.sql.
-- Deletes every WhatsApp chat, number and saved Meta key. Run in a transaction.
begin;

delete from vault.secrets s using whatsapp_connections c
where s.name in ('whatsapp_token_' || c.id, 'whatsapp_app_secret_' || c.id);

drop trigger if exists leads_whatsapp_follow_merge on leads;
drop function if exists whatsapp_follow_merge();
drop function if exists whatsapp_queue_reply(uuid, uuid, text);
drop function if exists whatsapp_record_status(uuid, text, text, uuid, text, text);
drop function if exists whatsapp_record_inbound(uuid, text, text, text, text, text, text, text, text, text, text, timestamptz, jsonb);
drop function if exists whatsapp_is_blocked(uuid, text, text);
drop function if exists set_whatsapp_secrets(uuid, text, text);
drop function if exists get_whatsapp_secrets(uuid);
drop function if exists clear_whatsapp_secrets(uuid);

drop table if exists whatsapp_opens, whatsapp_opt_outs, whatsapp_messages, whatsapp_conversations,
  whatsapp_number_agents, whatsapp_number_campaigns, whatsapp_numbers, whatsapp_connections cascade;
drop function if exists my_whatsapp_number_ids();

commit;
