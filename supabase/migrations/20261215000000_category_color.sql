-- The dot colour admins pick for a category. Empty = the colour it has always had (picked by id).
alter table public.categories add column color text
  check (color in ('amber', 'sky', 'emerald', 'violet', 'rose', 'orange', 'teal', 'lime', 'pink', 'indigo'));
