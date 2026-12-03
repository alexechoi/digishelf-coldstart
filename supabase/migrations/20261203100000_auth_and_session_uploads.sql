-- Personal CLI tokens and Claude session uploads.
--
-- A signed-in user creates a CLI token on /account. The one-line upload command
-- sends it to /api/sessions/*, which looks up the token's SHA-256 hash with the
-- service role, records an upload, and hands back a signed Storage upload URL for
-- sessions/<user_id>/<upload_id>.tar.gz. The raw token is never stored.

create table public.cli_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  label text not null default 'cli',
  token_hash text not null unique,
  token_hint text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index cli_tokens_user_id_idx on public.cli_tokens (user_id);

alter table public.cli_tokens enable row level security;

create policy "Users read their own CLI tokens"
  on public.cli_tokens for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users create their own CLI tokens"
  on public.cli_tokens for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users delete their own CLI tokens"
  on public.cli_tokens for delete to authenticated
  using ((select auth.uid()) = user_id);

create table public.session_uploads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null default 'claude-code',
  storage_path text not null,
  file_count integer not null default 0 check (file_count >= 0),
  bytes bigint not null default 0 check (bytes >= 0),
  status text not null default 'pending' check (status in ('pending', 'uploaded', 'failed')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index session_uploads_user_id_idx on public.session_uploads (user_id, created_at desc);

alter table public.session_uploads enable row level security;

create policy "Users read their own session uploads"
  on public.session_uploads for select to authenticated
  using ((select auth.uid()) = user_id);
-- Inserts and updates come only from the server (service role), after token checks.

-- Private bucket: objects live under <user_id>/...
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sessions', 'sessions', false, 52428800, array['application/gzip', 'application/x-gzip', 'application/octet-stream'])
on conflict (id) do nothing;

create policy "Users read their own session files"
  on storage.objects for select to authenticated
  using (bucket_id = 'sessions' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Users delete their own session files"
  on storage.objects for delete to authenticated
  using (bucket_id = 'sessions' and (storage.foldername(name))[1] = (select auth.uid())::text);
