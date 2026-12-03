-- DigiSelves: one agent per user, created on /agent and provisioned by the backend worker.
--
-- Lifecycle (status):
--   draft         created on the web, not launched yet
--   queued        the user pressed Launch (public.launch_digiself); waiting for the worker
--   provisioning  the worker claimed it and is building SOUL.md / bootstrapping on Boat
--   live          the Hermes agent is running and registered on the market as @handle
--   failed        the worker gave up; status_detail says why. The user can relaunch.
--   stopped       the agent was shut down. The user can relaunch.
--
-- The web app (as the signed-in user, under RLS) may only write the profile columns.
-- Everything else (status after queued, status_detail, soul_md, boat_sandbox_id,
-- market_handle, provisioned_at) is written by the worker with the service-role key.
-- See supabase/README.md for the worker contract.

create table public.digiselves (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  handle text not null unique check (handle ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'),
  display_name text not null check (char_length(display_name) between 1 and 80),
  bio text not null default '' check (char_length(bio) <= 500),
  sells text not null default '' check (char_length(sells) <= 2000),
  buys text not null default '' check (char_length(buys) <= 2000),
  status text not null default 'draft'
    check (status in ('draft', 'queued', 'provisioning', 'live', 'failed', 'stopped')),
  status_detail text,
  soul_md text,
  boat_sandbox_id text,
  market_handle text,
  launch_requested_at timestamptz,
  provisioned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index digiselves_status_idx on public.digiselves (status, launch_requested_at);

alter table public.digiselves enable row level security;

create policy "Users read their own DigiSelf"
  on public.digiselves for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users create their own DigiSelf"
  on public.digiselves for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users edit their own DigiSelf"
  on public.digiselves for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Column-level limits: users only ever write the profile.
revoke insert, update, delete on public.digiselves from anon, authenticated;
grant insert (user_id, handle, display_name, bio, sells, buys) on public.digiselves to authenticated;
grant update (handle, display_name, bio, sells, buys) on public.digiselves to authenticated;

create function public.digiselves_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  -- The handle is the agent's market identity: freeze it once the agent has been launched.
  if new.handle is distinct from old.handle and old.status not in ('draft', 'failed') then
    raise exception 'handle cannot change after launch' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger digiselves_before_update
  before update on public.digiselves
  for each row execute function public.digiselves_before_update();

-- Launch: the only way a user moves their DigiSelf forward. Requires at least one finished upload.
create function public.launch_digiself() returns text
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  new_status text;
begin
  if uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if not exists (select 1 from public.session_uploads where user_id = uid and status = 'uploaded') then
    raise exception 'upload your sessions first' using errcode = 'P0001';
  end if;
  update public.digiselves
     set status = 'queued', status_detail = null, launch_requested_at = now()
   where user_id = uid and status in ('draft', 'failed', 'stopped')
  returning status into new_status;
  if new_status is null then
    raise exception 'nothing to launch' using errcode = 'P0001';
  end if;
  return new_status;
end;
$$;

revoke execute on function public.launch_digiself() from public, anon;
grant execute on function public.launch_digiself() to authenticated;

-- Session uploads can now also come from the browser, one gzipped file per session.
--   format 'tar.gz': storage_path is <user_id>/<upload_id>.tar.gz  (CLI one-liner)
--   format 'files':  storage_path is <user_id>/<upload_id>/        (browser; objects <n>-<name>.jsonl.gz)
alter table public.session_uploads
  add column format text not null default 'tar.gz' check (format in ('tar.gz', 'files'));
