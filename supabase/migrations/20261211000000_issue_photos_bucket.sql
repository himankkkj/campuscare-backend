-- Issue photos live in Supabase Storage; the database stores only their path (issue_photos.path).
-- Public read (photos appear in the public feed), 2 MB max, images only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('issue-photos', 'issue-photos', true, 2097152, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do nothing;

-- A signed-in user may upload only into their own folder: "<their user id>/<file>".
-- No update or delete policy: uploaded photos cannot be replaced or removed by students.
create policy "upload own issue photos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'issue-photos' and (storage.foldername(name))[1] = auth.uid()::text);
