-- Who sent each admin invite, shown on the People page. Empty for invites made at deployment
-- (INITIAL_ADMINS) and for ones whose sender's account is gone.
alter table public.admin_invites add column invited_by uuid references public.users (id) on delete set null;
