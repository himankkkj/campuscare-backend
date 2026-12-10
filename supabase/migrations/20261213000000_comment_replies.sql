-- Replies to comments, one level deep (like Instagram/YouTube): a reply points to a top-level
-- comment on the same issue. The backend files a reply-to-a-reply under the same top-level
-- comment, so threads never nest deeper on small screens.
alter table public.comments
  add column parent_id int references public.comments on delete cascade;

create index comments_parent on public.comments (parent_id) where parent_id is not null;
