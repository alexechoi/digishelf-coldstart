-- DigiSelf avatars: the user uploads a photo (private), the provisioning worker redraws it in the
-- storybook style with fal.ai and publishes the result (public). See supabase/README.md.
--
--   avatar-uploads (private): <user_id>/<any file name>, written by the user, read by the worker.
--   avatars (public):         <user_id>/digiself.png|jpg, written by the worker (service role) only.

alter table public.digiselves
  add column avatar_path text check (avatar_path is null or char_length(avatar_path) <= 300),
  add column avatar_url text;

-- Users point avatar_path at their own upload; only the worker writes avatar_url.
grant insert (avatar_path) on public.digiselves to authenticated;
grant update (avatar_path) on public.digiselves to authenticated;

alter table public.digiselves
  add constraint digiselves_avatar_path_own_folder
  check (avatar_path is null or split_part(avatar_path, '/', 1) = user_id::text);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('avatar-uploads', 'avatar-uploads', false, 10485760, array['image/jpeg', 'image/png', 'image/webp']),
  ('avatars', 'avatars', true, 10485760, array['image/jpeg', 'image/png'])
on conflict (id) do nothing;

create policy "Users upload their own avatar photo"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'avatar-uploads' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Users replace their own avatar photo"
  on storage.objects for update to authenticated
  using (bucket_id = 'avatar-uploads' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Users read their own avatar photo"
  on storage.objects for select to authenticated
  using (bucket_id = 'avatar-uploads' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Users delete their own avatar photo"
  on storage.objects for delete to authenticated
  using (bucket_id = 'avatar-uploads' and (storage.foldername(name))[1] = (select auth.uid())::text);
