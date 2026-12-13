-- Cap how fast one user can upload photos, so a signed-in student can't fill the storage bucket
-- (a cheap denial-of-service / cost attack). The phone uploads straight to Supabase, bypassing the
-- API's rate limiter, so this has to be enforced here, in the storage layer.
--
-- Students can only post 5 reports/day (2 objects each: photo + thumb), so 20 uploads/hour is far
-- above any real use but ruinous for a script. Admins are trusted staff with no daily report limit
-- (they add fix photos in bulk), so they're exempt.

-- security definer (like public.is_admin): the count must bypass RLS on storage.objects, otherwise the
-- subquery inside the policy sees zero rows and the cap never triggers. Fail-safe: if the uploader
-- columns aren't set the count is 0, so this can never block a genuine upload.
create function public.recent_photo_uploads(uid uuid) returns int
  language sql stable security definer set search_path = '' as $$
  select count(*)::int from storage.objects o
  where o.bucket_id = 'issue-photos'
    and (o.owner = uid or o.owner_id = uid::text)
    and o.created_at > now() - interval '1 hour'
$$;

drop policy "upload issue photos" on storage.objects;
create policy "upload issue photos" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'issue-photos'
    and (public.is_admin() or public.recent_photo_uploads(auth.uid()) < 20)
  );
