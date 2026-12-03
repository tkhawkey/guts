-- =====================================================================
-- Gut Log — database setup
-- Run ONCE in Supabase: SQL Editor -> New query -> paste all -> Run.
-- Safe to re-run.
--
-- Afterwards, add the two sign-in emails in a SEPARATE query (see
-- SETUP.md) so they never end up in this file / the public repo.
-- Only those emails can read or write anything.
-- =====================================================================

create table if not exists public.family_members (
  email text primary key
);

-- True only when the signed-in user's email is on the family list.
create or replace function public.is_family()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.family_members
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

-- Every logged thing (food, poo, sleep, behaviour...) is one row here.
create table if not exists public.events (
  id             uuid primary key,
  occurred_at    timestamptz not null,
  type           text not null,
  data           jsonb not null default '{}'::jsonb,
  note           text,
  photo_paths    text[] not null default '{}',
  logged_by      uuid default auth.uid(),
  logged_by_name text,
  edited_by_name text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz
);
create index if not exists events_occurred_at_idx on public.events (occurred_at);
create index if not exists events_type_idx on public.events (type, occurred_at desc);

-- One evening review per day.
create table if not exists public.daily (
  day             date primary key,
  data            jsonb not null default '{}'::jsonb,
  updated_by_name text,
  updated_at      timestamptz not null default now()
);

-- Shared settings (e.g. the medical background passed to the AI).
create table if not exists public.settings (
  key        text primary key,
  value      text,
  updated_at timestamptz not null default now()
);

-- ---------- Row level security: family only ----------
alter table public.family_members enable row level security;  -- no policies = not readable via the API
alter table public.events   enable row level security;
alter table public.daily    enable row level security;
alter table public.settings enable row level security;

drop policy if exists "family events"   on public.events;
drop policy if exists "family daily"    on public.daily;
drop policy if exists "family settings" on public.settings;

create policy "family events"   on public.events   for all to authenticated
  using (public.is_family()) with check (public.is_family());
create policy "family daily"    on public.daily    for all to authenticated
  using (public.is_family()) with check (public.is_family());
create policy "family settings" on public.settings for all to authenticated
  using (public.is_family()) with check (public.is_family());

-- Live updates so each phone sees the other's entries straight away.
do $$
begin
  begin alter publication supabase_realtime add table public.events; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.daily;  exception when duplicate_object then null; end;
end $$;

-- ---------- Photos: private bucket, family only ----------
insert into storage.buckets (id, name, public)
values ('photos', 'photos', false)
on conflict (id) do update set public = false;

drop policy if exists "family photos read"   on storage.objects;
drop policy if exists "family photos insert" on storage.objects;
drop policy if exists "family photos update" on storage.objects;
drop policy if exists "family photos delete" on storage.objects;

create policy "family photos read" on storage.objects for select to authenticated
  using (bucket_id = 'photos' and public.is_family());
create policy "family photos insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and public.is_family());
create policy "family photos update" on storage.objects for update to authenticated
  using (bucket_id = 'photos' and public.is_family())
  with check (bucket_id = 'photos' and public.is_family());
create policy "family photos delete" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and public.is_family());
