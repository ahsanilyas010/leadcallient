-- Rollback for migration 00000000000125_workspace_integrations.sql.
-- Removes Vault secrets, RPCs, and workspace_integrations table.

delete from vault.secrets where name like 'integration\_%' escape '\';

drop function if exists set_workspace_integration_secret(uuid, text, text, text, text, jsonb, timestamptz, text);
drop function if exists set_workspace_integration_config(uuid, text, jsonb);
drop function if exists get_workspace_integration_secret(uuid, text);
drop function if exists clear_workspace_integration(uuid, text);
drop table if exists workspace_integrations;
