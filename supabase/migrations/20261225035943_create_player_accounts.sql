-- METROPOLIS player accounts: one profile per user and their cloud-saved cities.
-- Helper functions live in "private", which the Data API does not expose.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

/* ---------------------------- profiles ---------------------------- */
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.profiles is 'One row per player, created automatically at sign-up.';

/* --------------------------- city saves --------------------------- */
create table public.city_saves (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 32),
  city_name text not null check (char_length(city_name) between 1 and 80),
  mode text not null check (char_length(mode) between 1 and 32),
  population bigint not null default 0 check (population >= 0),
  funds double precision,
  -- gzip + base64 of the exported save file
  data text not null check (octet_length(data) between 1 and 4194304),
  size_bytes integer generated always as (octet_length(data)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name)
);
comment on table public.city_saves is 'Cloud-saved cities. At most 10 per player.';

/* ---------------------------- triggers ---------------------------- */
create function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create function private.limit_city_saves() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Serialise inserts per player so parallel requests cannot pass the limit.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  -- Same-name rows are ignored: those inserts become updates (upsert).
  if (select count(*) from public.city_saves s where s.user_id = new.user_id and s.name <> new.name) >= 10 then
    raise exception 'city_save_limit' using errcode = 'P0001', hint = 'Delete a cloud save first.';
  end if;
  return new;
end;
$$;

create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(nullif(btrim(left(btrim(new.raw_user_meta_data ->> 'display_name'), 40)), ''), 'Mayor'))
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function private.touch_updated_at(), private.limit_city_saves(), private.handle_new_user() from public, anon, authenticated;

create trigger profiles_touch before update on public.profiles
  for each row execute function private.touch_updated_at();
create trigger city_saves_touch before update on public.city_saves
  for each row execute function private.touch_updated_at();
create trigger city_saves_limit before insert on public.city_saves
  for each row execute function private.limit_city_saves();
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

/* ----------------------------- access ----------------------------- */
alter table public.profiles enable row level security;
alter table public.city_saves enable row level security;

revoke all on public.profiles, public.city_saves from public, anon, authenticated;
grant select, update (display_name) on public.profiles to authenticated;
grant select, delete,
  insert (name, city_name, mode, population, funds, data),
  update (name, city_name, mode, population, funds, data)
  on public.city_saves to authenticated;
grant all on public.profiles, public.city_saves to service_role;

create policy "Players read their own profile" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);
create policy "Players rename themselves" on public.profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy "Players read their own cities" on public.city_saves
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Players add their own cities" on public.city_saves
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Players update their own cities" on public.city_saves
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Players delete their own cities" on public.city_saves
  for delete to authenticated using ((select auth.uid()) = user_id);
