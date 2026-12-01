-- Keep the phone number exactly as it was typed or imported. phone_e164 stays
-- the number we dial and match on (and is what suppression hashes); this
-- column is only for display and audit, so the original text is never lost.
alter table leads add column if not exists phone_original text;
