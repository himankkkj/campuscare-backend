-- Merging a duplicate into another issue is one-way and irreversible, but unlike removal (which logs
-- its admin in status_changes) it left no record of who did it. Add an audit trail on the source row
-- so a merged-away complaint can always be traced back to the admin who merged it.
alter table public.issues
  add column merged_by uuid references public.users (id),
  add column merged_at timestamptz;
