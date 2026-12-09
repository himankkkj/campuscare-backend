-- Admin invite list: an invited email may sign in even without a @kletech.ac.in
-- address, and becomes admin on first sign-in. Everyone else still needs a college account.

create table public.admin_invites (
  email       text primary key check (email = lower(email)),
  invited_at  timestamptz not null default now()
);

alter table public.admin_invites enable row level security; -- no policies: backend only

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  invited boolean := exists (select 1 from public.admin_invites where email = lower(new.email));
begin
  if not invited and (new.email is null or lower(new.email) not like '%@kletech.ac.in') then
    raise exception 'Only @kletech.ac.in accounts can use CampusCare';
  end if;
  insert into public.users (id, email, name, role)
  values (new.id, lower(new.email),
          coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
          case when invited then 'admin' else 'student' end);
  return new;
end $$;
