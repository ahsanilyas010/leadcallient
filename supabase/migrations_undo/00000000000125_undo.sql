-- Rollback for migration 00000000000125_workspace_integrations.sql.
-- Removes Vault secrets, RPCs, workspace_integrations table, and the
-- lead_intake_tokens data_manager policy.

delete from vault.secrets where name like 'integration\_%' escape '\';

drop policy if exists lead_intake_tokens_data_manager on lead_intake_tokens;
drop function if exists set_workspace_integration_secret(uuid, text, text, text, text, jsonb, timestamptz, text);
drop function if exists set_workspace_integration_config(uuid, text, jsonb);
drop function if exists get_workspace_integration_secret(uuid, text);
drop function if exists clear_workspace_integration(uuid, text);
drop table if exists workspace_integrations;
