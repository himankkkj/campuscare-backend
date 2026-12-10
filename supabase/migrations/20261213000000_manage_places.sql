-- Admins add, rename and remove buildings, spots and categories from the app.
-- "Remove" archives: old issues still point at the row and keep its name, the report form and
-- sidebar stop offering it, and an admin can bring it back.
alter table public.buildings  add column archived boolean not null default false;
alter table public.spots      add column archived boolean not null default false;
alter table public.categories add column archived boolean not null default false;

-- No two with the same name, whatever the capitals ("CSE Block" and "cse block").
create unique index buildings_name_ci  on public.buildings (lower(name));
create unique index categories_name_ci on public.categories (lower(name));
create unique index spots_name_ci      on public.spots (building_id, floor, lower(name));
