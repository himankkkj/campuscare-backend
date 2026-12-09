-- CampusCare initial schema (PostgreSQL / Supabase)
-- Every table is in BCNF. Derived values (status, upvotes, fix time, overdue,
-- priority, issue code, strikes) are computed in views, never stored.
-- RLS is ON for every table: no policy = no access. Each feature adds its own policies.

-- ---------------------------------------------------------------- tables

create table public.users (                -- profile row for each Supabase auth user
  id         uuid primary key references auth.users on delete cascade,
  email      text not null unique,
  name       text not null,
  role       text not null default 'student' check (role in ('student', 'admin')),
  banned_at  timestamptz                    -- null = allowed to post
);

create table public.buildings (
  id    serial primary key,
  name  text not null unique
);

create table public.spots (                -- e.g. CSE Block, floor 2, Boys washroom
  id           serial primary key,
  building_id  int not null references public.buildings,
  floor        smallint not null,
  name         text not null,
  unique (building_id, floor, name)
);

create table public.departments (
  id    serial primary key,
  name  text not null unique
);

create table public.categories (
  id             serial primary key,
  name           text not null unique,
  severity       smallint not null check (severity between 0 and 10),
  department_id  int not null references public.departments   -- default routing suggestion
);

create table public.issues (
  id             serial primary key,
  title          text not null check (length(trim(title)) between 1 and 120),
  description    text check (length(description) <= 2000),
  category_id    int  not null references public.categories,
  spot_id        int  not null references public.spots,
  landmark       text check (length(landmark) <= 120),
  reporter_id    uuid not null references public.users,
  is_anonymous   boolean not null default false,
  department_id  int  references public.departments,     -- admin's choice; null = unassigned
  merged_into    int  references public.issues,           -- duplicate -> main issue
  created_at     timestamptz not null default now(),
  check (merged_into is distinct from id)
);

create table public.issue_photos (
  id        serial primary key,
  issue_id  int  not null references public.issues on delete cascade,
  path      text not null,                 -- object path in the storage bucket
  kind      text not null default 'report' check (kind in ('report', 'after'))
);

create table public.upvotes (
  user_id   uuid references public.users on delete cascade,
  issue_id  int  references public.issues on delete cascade,
  voted_at  timestamptz not null default now(),
  primary key (user_id, issue_id)          -- one upvote per student
);

create table public.comments (
  id          serial primary key,
  issue_id    int  not null references public.issues on delete cascade,
  user_id     uuid not null references public.users on delete cascade,
  body        text not null check (length(trim(body)) between 1 and 1000),
  created_at  timestamptz not null default now()
);

-- Single source of truth for status. No rows = 'open'.
create table public.status_changes (
  id          serial primary key,
  issue_id    int  not null references public.issues on delete cascade,
  status      text not null check (status in
                ('assigned', 'in_progress', 'fixed', 'reopened', 'closed', 'removed')),
  changed_by  uuid references public.users,  -- null = system (auto-close)
  changed_at  timestamptz not null default now()
);

create table public.notifications (
  user_id    uuid references public.users on delete cascade,
  change_id  int  references public.status_changes on delete cascade,
  read_at    timestamptz,                  -- null = unread
  primary key (user_id, change_id)
);

create table public.reports (              -- "report this post"
  user_id      uuid references public.users on delete cascade,
  issue_id     int  references public.issues on delete cascade,
  reason       text not null check (reason in ('spam', 'offensive', 'off_topic', 'duplicate')),
  reported_at  timestamptz not null default now(),
  primary key (user_id, issue_id)          -- one report per student per post
);

create index on public.spots (building_id);
create index on public.issues (spot_id);
create index on public.issues (category_id);
create index on public.issues (department_id);
create index on public.issues (reporter_id);
create index on public.upvotes (issue_id);
create index on public.comments (issue_id);
create index on public.reports (issue_id);
create index on public.status_changes (issue_id, changed_at desc);

-- ---------------------------------------------------------------- auth hook
-- Only @kletech.ac.in accounts can sign up; enforced in the database so no
-- client-side bypass is possible. Creates the profile row on first sign-in.

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.email is null or lower(new.email) not like '%@kletech.ac.in' then
    raise exception 'Only @kletech.ac.in accounts can use CampusCare';
  end if;
  insert into public.users (id, email, name)
  values (new.id, lower(new.email),
          coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)));
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.users where id = auth.uid() and role = 'admin')
$$;

-- ---------------------------------------------------------------- views (derived data)

create view public.issue_summary as
select i.*,
       'CC-' || lpad(i.id::text, 4, '0')                                as code,
       coalesce(last.status, 'open')                                    as status,
       (select count(*) from public.upvotes u where u.issue_id = i.id)  as upvotes,
       (select count(*) from public.reports r where r.issue_id = i.id)  as report_count,
       (select max(sc.changed_at) from public.status_changes sc
         where sc.issue_id = i.id and sc.status = 'fixed')              as fixed_at,
       coalesce(last.status, 'open') not in ('fixed', 'closed', 'removed')
         and i.created_at < now() - interval '14 days'                  as is_overdue
from public.issues i
left join lateral (
  select sc.status from public.status_changes sc
  where sc.issue_id = i.id
  order by sc.changed_at desc, sc.id desc
  limit 1
) last on true;

-- Admin priority queue: upvotes + days open x 2 + category severity
create view public.admin_queue as
select s.*,
       s.upvotes
       + floor(extract(epoch from now() - s.created_at) / 86400)::int * 2
       + c.severity                                                     as priority
from public.issue_summary s
join public.categories c on c.id = s.category_id
where s.status not in ('closed', 'removed') and s.merged_into is null;

-- Public dashboard: per-department accountability (aggregates only, no names)
create view public.department_stats as
select d.name                                                           as department,
       count(s.id)                                                      as total_issues,
       count(*) filter (where s.status not in ('fixed', 'closed', 'removed')) as open_issues,
       count(*) filter (where s.is_overdue)                             as overdue_issues,
       avg(s.fixed_at - s.created_at)                                   as avg_fix_time
from public.departments d
left join public.issue_summary s on s.department_id = d.id and s.merged_into is null
group by d.name;

-- Strikes = removed posts. Derived, never stored.
create view public.user_strikes as
select i.reporter_id as user_id, count(*) as strikes
from public.issues i
join public.status_changes sc on sc.issue_id = i.id and sc.status = 'removed'
group by i.reporter_id;

-- Views run with the owner's rights and would bypass RLS, so the API roles get
-- nothing until a feature exposes a view deliberately (masking anonymous reporters).
revoke all on public.issue_summary, public.admin_queue,
              public.department_stats, public.user_strikes from anon, authenticated;

-- ---------------------------------------------------------------- row level security

alter table public.users          enable row level security;
alter table public.buildings      enable row level security;
alter table public.spots          enable row level security;
alter table public.departments    enable row level security;
alter table public.categories     enable row level security;
alter table public.issues         enable row level security;
alter table public.issue_photos   enable row level security;
alter table public.upvotes        enable row level security;
alter table public.comments       enable row level security;
alter table public.status_changes enable row level security;
alter table public.notifications  enable row level security;
alter table public.reports        enable row level security;

-- Lookup lists are public (needed for the report form and the public dashboard).
create policy "lookups are public" on public.buildings   for select using (true);
create policy "lookups are public" on public.spots       for select using (true);
create policy "lookups are public" on public.departments for select using (true);
create policy "lookups are public" on public.categories  for select using (true);

-- Admins manage lookup lists.
create policy "admins manage" on public.buildings   for all using (public.is_admin()) with check (public.is_admin());
create policy "admins manage" on public.spots       for all using (public.is_admin()) with check (public.is_admin());
create policy "admins manage" on public.departments for all using (public.is_admin()) with check (public.is_admin());
create policy "admins manage" on public.categories  for all using (public.is_admin()) with check (public.is_admin());

-- A user sees their own profile; admins see everyone.
create policy "own profile or admin" on public.users
  for select using (id = auth.uid() or public.is_admin());
