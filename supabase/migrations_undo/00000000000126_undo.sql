-- Rollback for migration 00000000000126_api_keys.sql.
-- Drops only what 126 created. It touches no Vault secrets and no other table.
-- MCP call records written to audit_log (action 'mcp_call') are kept.
begin;
drop table if exists api_keys;
commit;
