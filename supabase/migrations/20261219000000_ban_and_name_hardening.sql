-- Two bits of hardening found in the auth pen-test:
--  1. The display name comes from signup metadata (attacker-controlled). Collapse its whitespace and
--     cap it at 80 chars so it can't break layouts or hide spoofing in runs of spaces/newlines.
--  2. A banned user can't post or comment, but the storage upload policy never checked the ban, so
--     they could still push orphan photos into the bucket. Add a not-banned gate.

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
          left(coalesce(nullif(btrim(regexp_replace(new.raw_user_meta_data ->> 'full_name', '\s+', ' ', 'g')), ''),
                        split_part(new.email, '@', 1)), 80),
          case when invited then 'admin' else 'student' end);
  return new;
end $$;

-- Mirrors public.is_admin(): security definer so the policy can read public.users past its RLS.
create function public.is_banned() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.users where id = auth.uid() and banned_at is not null)
$$;

drop policy "upload issue photos" on storage.objects;
create policy "upload issue photos" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'issue-photos'
    and not public.is_banned()
    and (public.is_admin() or public.recent_photo_uploads(auth.uid()) < 20)
  );
