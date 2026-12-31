-- Rollback for migration 00000000000130_phone_provider.sql.
-- Every company goes back to Zoom Phone. Saved Twilio credentials, numbers and
-- call history are kept (their tables are older than migration 130). The
-- tighter grants on twilio_credentials / twilio_numbers are also kept on
-- purpose: nothing needs the wider ones.

drop function if exists clear_twilio_credentials(uuid);
alter table workspaces drop constraint if exists workspaces_phone_provider_check;
alter table workspaces drop column if exists phone_provider;

notify pgrst, 'reload schema';
