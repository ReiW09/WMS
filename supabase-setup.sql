-- Skema database, RLS, Realtime, dan Storage untuk WMS Kain Tekstil
-- Jalankan seluruh skrip ini di Supabase SQL Editor.

-- 1. Profil pengguna (hanya untuk tampilan nama & pencarian, bukan otorisasi)
create table if not exists public.wms_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  name text not null default '',
  created_at timestamptz not null default now()
);

-- 2. Daftar staf dan peran per divisi
create table if not exists public.wms_staff (
  id uuid primary key references auth.users (id) on delete cascade,
  roles text[] not null default '{}',
  is_admin boolean not null default false,
  updated_at timestamptz not null default now()
);

-- 3. Permintaan pendaftaran pengguna baru (menunggu persetujuan admin)
create table if not exists public.wms_regreq (
  id uuid primary key references auth.users (id) on delete cascade,
  roles text[] not null default '{}',
  note text not null default '',
  w text not null default '',
  ts bigint not null default (extract(epoch from now()) * 1000)::bigint,
  st text not null default 'pending' check (st in ('pending', 'tolak'))
);

-- 4. Penyimpanan dokumen operasional WMS (SJ, roll, order, log, opname, retur, config, meta)
create table if not exists public.wms_store (
  collection text not null check (collection in ('sjs', 'rolls', 'orders', 'log', 'opname', 'opscan', 'retur', 'config', 'meta')),
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (collection, id)
);

create index if not exists wms_store_collection_idx on public.wms_store (collection);

-- 5. Kunci penomoran atomik (IN, INV, SJK, OPN, RTR, SO)
create table if not exists public.wms_locks (
  name text primary key,
  holder text not null,
  expires_at timestamptz not null
);

alter table public.wms_profiles enable row level security;
alter table public.wms_staff enable row level security;
alter table public.wms_regreq enable row level security;
alter table public.wms_store enable row level security;
alter table public.wms_locks enable row level security;

grant select, update on public.wms_profiles to authenticated;
grant select, insert, update, delete on public.wms_staff to authenticated;
grant select, insert, update, delete on public.wms_regreq to authenticated;
grant select, insert, update, delete on public.wms_store to authenticated;

-- Fungsi helper otorisasi (SECURITY DEFINER agar tidak memicu rekursi RLS)
create or replace function public.wms_is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select is_admin from public.wms_staff where id = (select auth.uid())),
    false
  )
$$;

create or replace function public.wms_is_approved()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.wms_staff
    where id = (select auth.uid())
      and (is_admin or cardinality(roles) > 0)
  )
$$;

revoke all on function public.wms_is_admin() from public, anon;
revoke all on function public.wms_is_approved() from public, anon;
grant execute on function public.wms_is_admin() to authenticated;
grant execute on function public.wms_is_approved() to authenticated;

-- Fungsi kunci penomoran atomik
create or replace function public.wms_try_lock(p_name text, p_holder text, p_ttl_ms integer default 3000)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_exp timestamptz := v_now + (greatest(p_ttl_ms, 500) || ' milliseconds')::interval;
  v_holder text;
begin
  if not public.wms_is_approved() then
    raise exception 'permission_denied' using errcode = '42501';
  end if;

  insert into public.wms_locks (name, holder, expires_at)
  values (p_name, p_holder, v_exp)
  on conflict (name) do update
    set holder = excluded.holder,
        expires_at = excluded.expires_at
    where public.wms_locks.expires_at < v_now
       or public.wms_locks.holder = excluded.holder
  returning holder into v_holder;

  return v_holder = p_holder;
end;
$$;

create or replace function public.wms_release_lock(p_name text, p_holder text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.wms_is_approved() then
    return;
  end if;
  delete from public.wms_locks
  where name = p_name and holder = p_holder;
end;
$$;

revoke all on function public.wms_try_lock(text, text, integer) from public, anon;
revoke all on function public.wms_release_lock(text, text) from public, anon;
grant execute on function public.wms_try_lock(text, text, integer) to authenticated;
grant execute on function public.wms_release_lock(text, text) to authenticated;

-- Trigger updated_at otomatis
create or replace function public.wms_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_wms_store_updated_at on public.wms_store;
create trigger trg_wms_store_updated_at
  before update on public.wms_store
  for each row execute procedure public.wms_set_updated_at();

drop trigger if exists trg_wms_staff_updated_at on public.wms_staff;
create trigger trg_wms_staff_updated_at
  before update on public.wms_staff
  for each row execute procedure public.wms_set_updated_at();

-- Trigger buat profil otomatis saat user mendaftar di Auth
create or replace function public.handle_wms_profile_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.wms_profiles (id, email, name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(nullif(trim(new.raw_user_meta_data->>'name'), ''), split_part(coalesce(new.email, 'Pengguna'), '@', 1))
  )
  on conflict (id) do update
    set email = excluded.email,
        name = case when public.wms_profiles.name = '' then excluded.name else public.wms_profiles.name end;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_wms_profile on auth.users;
create trigger on_auth_user_created_wms_profile
  after insert on auth.users
  for each row execute procedure public.handle_wms_profile_user();

-- Backfill profil untuk user yang sudah terdaftar sebelum skrip ini dijalankan
insert into public.wms_profiles (id, email, name)
select
  u.id,
  coalesce(u.email, ''),
  coalesce(nullif(trim(u.raw_user_meta_data->>'name'), ''), split_part(coalesce(u.email, 'Pengguna'), '@', 1))
from auth.users u
on conflict (id) do nothing;

-- RLS: wms_profiles
drop policy if exists "WMS profiles read" on public.wms_profiles;
create policy "WMS profiles read"
  on public.wms_profiles for select to authenticated
  using ((select auth.uid()) = id or (select public.wms_is_approved()));

drop policy if exists "WMS profiles update own" on public.wms_profiles;
create policy "WMS profiles update own"
  on public.wms_profiles for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- RLS: wms_staff
drop policy if exists "WMS staff read" on public.wms_staff;
create policy "WMS staff read"
  on public.wms_staff for select to authenticated
  using ((select auth.uid()) = id or (select public.wms_is_admin()));

drop policy if exists "WMS staff admin insert" on public.wms_staff;
create policy "WMS staff admin insert"
  on public.wms_staff for insert to authenticated
  with check ((select public.wms_is_admin()));

drop policy if exists "WMS staff admin update" on public.wms_staff;
create policy "WMS staff admin update"
  on public.wms_staff for update to authenticated
  using ((select public.wms_is_admin()))
  with check ((select public.wms_is_admin()));

drop policy if exists "WMS staff admin delete" on public.wms_staff;
create policy "WMS staff admin delete"
  on public.wms_staff for delete to authenticated
  using ((select public.wms_is_admin()));

-- RLS: wms_regreq
drop policy if exists "WMS regreq read" on public.wms_regreq;
create policy "WMS regreq read"
  on public.wms_regreq for select to authenticated
  using ((select auth.uid()) = id or (select public.wms_is_admin()));

drop policy if exists "WMS regreq insert own" on public.wms_regreq;
create policy "WMS regreq insert own"
  on public.wms_regreq for insert to authenticated
  with check ((select auth.uid()) = id and st = 'pending');

drop policy if exists "WMS regreq admin update" on public.wms_regreq;
create policy "WMS regreq admin update"
  on public.wms_regreq for update to authenticated
  using ((select public.wms_is_admin()))
  with check ((select public.wms_is_admin()));

drop policy if exists "WMS regreq delete" on public.wms_regreq;
create policy "WMS regreq delete"
  on public.wms_regreq for delete to authenticated
  using ((select auth.uid()) = id or (select public.wms_is_admin()));

-- RLS: wms_store
drop policy if exists "WMS store read" on public.wms_store;
create policy "WMS store read"
  on public.wms_store for select to authenticated
  using ((select public.wms_is_approved()));

drop policy if exists "WMS store insert" on public.wms_store;
create policy "WMS store insert"
  on public.wms_store for insert to authenticated
  with check (
    (select public.wms_is_admin())
    or ((select public.wms_is_approved()) and collection <> 'config')
  );

drop policy if exists "WMS store update" on public.wms_store;
create policy "WMS store update"
  on public.wms_store for update to authenticated
  using (
    (select public.wms_is_admin())
    or ((select public.wms_is_approved()) and collection <> 'config')
  )
  with check (
    (select public.wms_is_admin())
    or ((select public.wms_is_approved()) and collection <> 'config')
  );

drop policy if exists "WMS store delete" on public.wms_store;
create policy "WMS store delete"
  on public.wms_store for delete to authenticated
  using ((select public.wms_is_admin()));

-- Aktifkan Realtime untuk tabel sinkronisasi
do $$
begin
  alter publication supabase_realtime add table public.wms_store;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.wms_staff;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.wms_regreq;
exception when duplicate_object then null;
end $$;

-- Bucket Storage privat untuk foto barang, barcode, dan PDF retur
insert into storage.buckets (id, name, public)
values ('wms-files', 'wms-files', false)
on conflict (id) do nothing;

drop policy if exists "WMS files select" on storage.objects;
create policy "WMS files select"
  on storage.objects for select to authenticated
  using (bucket_id = 'wms-files' and (select public.wms_is_approved()));

drop policy if exists "WMS files insert" on storage.objects;
create policy "WMS files insert"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'wms-files' and (select public.wms_is_approved()));

drop policy if exists "WMS files update" on storage.objects;
create policy "WMS files update"
  on storage.objects for update to authenticated
  using (bucket_id = 'wms-files' and (select public.wms_is_approved()))
  with check (bucket_id = 'wms-files' and (select public.wms_is_approved()));

drop policy if exists "WMS files delete" on storage.objects;
create policy "WMS files delete"
  on storage.objects for delete to authenticated
  using (bucket_id = 'wms-files' and (select public.wms_is_admin()));

-- Jadikan admin pertama (GANTI email di bawah ini dengan email akun admin Anda setelah mendaftar):
-- insert into public.wms_staff (id, roles, is_admin)
-- select id, '{}', true from auth.users where email = 'admin@contoh.com'
-- on conflict (id) do update set is_admin = true;
