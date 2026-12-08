-- Step 1 of moving CallingCRM (leads.assorted.group) people into a
-- LeadCallient company. Run this in the CallingCRM Supabase project's SQL
-- editor (Dashboard -> SQL Editor), copy the single JSON cell it returns, and
-- save it as callingcrm-users.json next to this repo (it is git-ignored).
-- Then run step 2: scripts/import-callingcrm-users.ts.
--
-- The file holds bcrypt password hashes so people keep their current
-- password. Treat it like a password file: never commit or share it, and
-- delete it once the import is done.

select coalesce(json_agg(row_to_json(x) order by x.role, x.full_name), '[]'::json) as users
from (
  select
    p.id,
    u.email,
    p.full_name,
    p.agent_code,
    p.role::text as role,
    t.name as team,
    p.phone,
    p.timezone,
    p.is_active,
    p.joined_on,
    p.must_change_password,
    u.encrypted_password as password_hash
  from profiles p
  join auth.users u on u.id = p.id
  left join teams t on t.id = p.team_id
  where u.email is not null
) x;
