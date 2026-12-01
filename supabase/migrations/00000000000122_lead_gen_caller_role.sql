-- Lead Gen Caller: a calling role for lead-generation teams. Unlike the
-- existing `lead_gen` role (which finds and hands over leads and never dials),
-- a Lead Gen Caller works their own assigned leads through the dial
-- workspace, on a Zoom Phone connection set up for this role (migration 124).
-- A separate migration from the policies that use it, because a new enum
-- value can't be used in the transaction that adds it.
alter type app_role add value if not exists 'lead_gen_caller';
