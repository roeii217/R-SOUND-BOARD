-- ============================================================================
-- Cue: remote soundboard. Supabase schema.
-- Run this whole file once in the Supabase SQL editor. It is safe to re-run.
--
-- BEFORE YOU RUN IT: Authentication -> Sign In / Providers -> enable
-- "Allow anonymous sign-ins". Each device gets an anonymous identity, so nobody
-- has to create an account.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.rooms (
  id            uuid primary key default gen_random_uuid(),
  code          text not null unique,
  name          text not null default 'My Soundboard'
                  check (char_length(name) between 1 and 60),
  owner_id      uuid not null references auth.users(id) on delete cascade,
  master_volume real not null default 1 check (master_volume >= 0 and master_volume <= 1),
  muted         boolean not null default false,
  layout        jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists rooms_owner_idx on public.rooms(owner_id);

create table if not exists public.room_members (
  room_id   uuid not null references public.rooms(id) on delete cascade,
  user_id   uuid not null references auth.users(id) on delete cascade,
  role      text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);
create index if not exists room_members_user_idx on public.room_members(user_id);

create table if not exists public.categories (
  id         uuid primary key default gen_random_uuid(),
  room_id    uuid not null references public.rooms(id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 40),
  color      text not null default '#8b7cff',
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists categories_room_idx on public.categories(room_id, sort_order);

create table if not exists public.sounds (
  id            uuid primary key default gen_random_uuid(),
  room_id       uuid not null references public.rooms(id) on delete cascade,
  category_id   uuid references public.categories(id) on delete set null,
  name          text not null check (char_length(name) between 1 and 60),
  emoji         text,
  color         text,
  storage_path  text not null,
  mime_type     text not null default 'audio/mpeg',
  size_bytes    bigint not null default 0,
  duration_ms   integer not null default 0,
  volume        real not null default 1 check (volume >= 0 and volume <= 1),
  loop          boolean not null default false,
  playback_mode text not null default 'restart'
                  check (playback_mode in ('restart', 'overlap', 'toggle')),
  hotkey        text,
  sort_order    integer not null default 0,
  created_at    timestamptz not null default now()
);
create index if not exists sounds_room_idx on public.sounds(room_id, sort_order);
create index if not exists sounds_category_idx on public.sounds(category_id);

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists rooms_touch on public.rooms;
create trigger rooms_touch before update on public.rooms
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Helper functions
-- ---------------------------------------------------------------------------

-- SECURITY DEFINER so RLS policies on room_members can use it without recursing.
create or replace function public.is_room_member(p_room uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_room is not null and exists (
    select 1 from public.room_members m
    where m.room_id = p_room and m.user_id = auth.uid()
  );
$$;

-- Safe uuid cast (returns null instead of raising) for storage policies.
create or replace function public.try_uuid(t text)
returns uuid language plpgsql immutable as $$
begin
  return t::uuid;
exception when others then
  return null;
end $$;

-- 6 character room code, no ambiguous characters (no I, L, O, 0, 1).
create or replace function public.gen_room_code()
returns text language plpgsql volatile as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  bytes bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  result text := '';
  i int;
begin
  for i in 0..5 loop
    result := result || substr(alphabet, (get_byte(bytes, i) % length(alphabet)) + 1, 1);
  end loop;
  return result;
end $$;

-- ---------------------------------------------------------------------------
-- RPCs (the only way to create or join rooms)
-- ---------------------------------------------------------------------------

create or replace function public.create_room(p_name text default 'My Soundboard')
returns public.rooms
language plpgsql security definer set search_path = public as $$
declare
  v_room  public.rooms;
  v_tries int := 0;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  if (select count(*) from public.rooms where owner_id = auth.uid()) >= 20 then
    raise exception 'too_many_rooms' using errcode = '53400';
  end if;

  loop
    begin
      insert into public.rooms (code, name, owner_id)
      values (
        public.gen_room_code(),
        left(coalesce(nullif(trim(p_name), ''), 'My Soundboard'), 60),
        auth.uid()
      )
      returning * into v_room;
      exit;
    exception when unique_violation then
      v_tries := v_tries + 1;
      if v_tries > 10 then raise; end if;
    end;
  end loop;

  insert into public.room_members (room_id, user_id, role)
  values (v_room.id, auth.uid(), 'owner');

  return v_room;
end $$;

create or replace function public.join_room(p_code text)
returns public.rooms
language plpgsql security definer set search_path = public as $$
declare
  v_room public.rooms;
  v_code text;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  v_code := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));

  select * into v_room from public.rooms where code = v_code;
  if not found then
    raise exception 'room_not_found' using errcode = 'P0002';
  end if;

  if not exists (
       select 1 from public.room_members
       where room_id = v_room.id and user_id = auth.uid())
     and (select count(*) from public.room_members where room_id = v_room.id) >= 50
  then
    raise exception 'room_full' using errcode = '53400';
  end if;

  insert into public.room_members (room_id, user_id, role)
  values (v_room.id, auth.uid(), 'member')
  on conflict do nothing;

  return v_room;
end $$;

-- Owner only: issue a new code and remove every other member.
create or replace function public.rotate_room_code(p_room uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_code  text;
  v_tries int := 0;
begin
  if not exists (select 1 from public.rooms where id = p_room and owner_id = auth.uid()) then
    raise exception 'not_owner' using errcode = '42501';
  end if;

  loop
    begin
      v_code := public.gen_room_code();
      update public.rooms set code = v_code where id = p_room;
      exit;
    exception when unique_violation then
      v_tries := v_tries + 1;
      if v_tries > 10 then raise; end if;
    end;
  end loop;

  delete from public.room_members where room_id = p_room and user_id <> auth.uid();
  return v_code;
end $$;

create or replace function public.delete_room(p_room uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.rooms where id = p_room and owner_id = auth.uid();
end $$;

-- Atomic reorder. SECURITY INVOKER (default), so RLS still applies.
create or replace function public.reorder_sounds(p_room uuid, p_ids uuid[])
returns void
language sql as $$
  update public.sounds s
     set sort_order = (t.ord - 1)::int
    from unnest(p_ids) with ordinality as t(id, ord)
   where s.id = t.id and s.room_id = p_room;
$$;

create or replace function public.reorder_categories(p_room uuid, p_ids uuid[])
returns void
language sql as $$
  update public.categories c
     set sort_order = (t.ord - 1)::int
    from unnest(p_ids) with ordinality as t(id, ord)
   where c.id = t.id and c.room_id = p_room;
$$;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.rooms        enable row level security;
alter table public.room_members enable row level security;
alter table public.categories   enable row level security;
alter table public.sounds       enable row level security;

revoke all on public.rooms, public.room_members, public.categories, public.sounds from anon;
revoke all on public.rooms, public.room_members from authenticated;

-- rooms: members read; members update only name / volume / mute / layout.
grant select on public.rooms to authenticated;
grant update (name, master_volume, muted, layout) on public.rooms to authenticated;

drop policy if exists rooms_select on public.rooms;
create policy rooms_select on public.rooms for select to authenticated
  using (public.is_room_member(id));

drop policy if exists rooms_update on public.rooms;
create policy rooms_update on public.rooms for update to authenticated
  using (public.is_room_member(id)) with check (public.is_room_member(id));

-- room_members: members see who else is in the room, and can leave.
grant select, delete on public.room_members to authenticated;

drop policy if exists members_select on public.room_members;
create policy members_select on public.room_members for select to authenticated
  using (public.is_room_member(room_id));

drop policy if exists members_leave on public.room_members;
create policy members_leave on public.room_members for delete to authenticated
  using (user_id = auth.uid() and role <> 'owner');

-- categories + sounds: full access for members of the room.
grant select, insert, update, delete on public.categories, public.sounds to authenticated;

drop policy if exists categories_all on public.categories;
create policy categories_all on public.categories for all to authenticated
  using (public.is_room_member(room_id)) with check (public.is_room_member(room_id));

drop policy if exists sounds_all on public.sounds;
create policy sounds_all on public.sounds for all to authenticated
  using (public.is_room_member(room_id)) with check (public.is_room_member(room_id));

revoke all on function public.create_room(text)                from public, anon;
revoke all on function public.join_room(text)                  from public, anon;
revoke all on function public.rotate_room_code(uuid)           from public, anon;
revoke all on function public.delete_room(uuid)                from public, anon;
revoke all on function public.reorder_sounds(uuid, uuid[])     from public, anon;
revoke all on function public.reorder_categories(uuid, uuid[]) from public, anon;
revoke all on function public.is_room_member(uuid)             from public, anon;

grant execute on function public.create_room(text)                to authenticated;
grant execute on function public.join_room(text)                  to authenticated;
grant execute on function public.rotate_room_code(uuid)           to authenticated;
grant execute on function public.delete_room(uuid)                to authenticated;
grant execute on function public.reorder_sounds(uuid, uuid[])     to authenticated;
grant execute on function public.reorder_categories(uuid, uuid[]) to authenticated;
grant execute on function public.is_room_member(uuid)             to authenticated;
grant execute on function public.try_uuid(text)                   to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: one public bucket. Objects live at  <room_id>/<sound_id>.<ext>
-- Paths contain unguessable UUIDs, so public read is fine and gives the computer
-- fast, cacheable downloads. Only room members can write.
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'sounds', 'sounds', true, 26214400,
  array['audio/*', 'video/webm', 'video/mp4', 'application/ogg']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "cue sounds read"   on storage.objects;
drop policy if exists "cue sounds insert" on storage.objects;
drop policy if exists "cue sounds update" on storage.objects;
drop policy if exists "cue sounds delete" on storage.objects;

create policy "cue sounds read" on storage.objects for select to authenticated
  using (bucket_id = 'sounds'
         and public.is_room_member(public.try_uuid((storage.foldername(name))[1])));

create policy "cue sounds insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'sounds'
              and public.is_room_member(public.try_uuid((storage.foldername(name))[1])));

create policy "cue sounds update" on storage.objects for update to authenticated
  using (bucket_id = 'sounds'
         and public.is_room_member(public.try_uuid((storage.foldername(name))[1])));

create policy "cue sounds delete" on storage.objects for delete to authenticated
  using (bucket_id = 'sounds'
         and public.is_room_member(public.try_uuid((storage.foldername(name))[1])));

-- ---------------------------------------------------------------------------
-- Realtime: commands, acknowledgements, presence and WebRTC signaling all use
-- Broadcast and Presence on the channel "room:<room uuid>". No tables are needed
-- in the publication, so nothing to configure here.
-- ---------------------------------------------------------------------------
