-- Step 5: closing the loop.
-- 1. Every status change notifies the people who care: the reporter and everyone who upvoted
--    (a removal only tells the reporter), never the person who made the change.
-- 2. A fix the reporter neither confirms nor disputes closes itself after 7 days.

create function public.notify_status_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications (user_id, change_id)
  select distinct w.user_id, new.id
  from (
    select i.reporter_id as user_id from public.issues i where i.id = new.issue_id
    union
    select u.user_id from public.upvotes u where u.issue_id = new.issue_id and new.status <> 'removed'
  ) w
  where w.user_id is distinct from new.changed_by;
  return new;
end $$;

create trigger status_change_notifies
after insert on public.status_changes
for each row execute function public.notify_status_change();

-- Days a fix waits for the reporter before it closes on its own.
create function public.close_stale_fixes() returns int
language sql security definer set search_path = '' as $$
  with closed as (
    insert into public.status_changes (issue_id, status, changed_by)
    select s.id, 'closed', null                           -- null = CampusCare (system)
    from public.issue_summary s
    where s.status = 'fixed' and s.merged_into is null
      and s.fixed_at < now() - interval '7 days'
    returning 1
  )
  select count(*)::int from closed;
$$;

-- Run it hourly where pg_cron exists (Supabase). Local test databases skip this.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('close-stale-fixes', '0 * * * *', 'select public.close_stale_fixes()');
  end if;
end $$;

-- Reading your own notifications goes through the backend; no direct API access.
create index notifications_unread on public.notifications (user_id) where read_at is null;
