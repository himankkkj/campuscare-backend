-- Photos used to live under the uploader's user id ("<uid>/<file>"), which put that id in the public
-- photo URL and so revealed who posted an "anonymous" issue -- and let anyone cluster one person's
-- anonymous posts by their shared folder. Uploads now go to a random folder instead. Supabase still
-- records the uploader in storage.objects.owner, and the issue's reporter_id (never sent to other
-- users) stays the source of truth for who posted, so staff can still see it.

-- Any signed-in user may upload into the bucket; the path no longer has to match their id. No update
-- or delete policy still exists, so uploaded photos can't be replaced or removed by students.
drop policy "upload own issue photos" on storage.objects;
create policy "upload issue photos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'issue-photos');

-- A stored photo belongs to exactly one issue, so a path shown in the feed can't be reattached to
-- someone else's report.
alter table public.issue_photos add constraint issue_photos_path_key unique (path);
