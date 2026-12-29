-- Peran 'backup' (HANYA-BACA) untuk akun backup otomatis Google Sheets.
-- Jalankan skrip ini SEKALI di Supabase SQL Editor, setelah supabase-setup.sql.
-- Akun dengan peran 'backup' saja bisa MEMBACA semua data WMS, tetapi TIDAK bisa mengubah apa pun.

-- 1. Fungsi: apakah user boleh menulis (admin, atau punya peran divisi selain 'backup')
create or replace function public.wms_can_write()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.wms_staff s
    where s.id = (select auth.uid())
      and (
        s.is_admin
        or exists (select 1 from unnest(s.roles) as r(role) where r.role <> 'backup')
      )
  )
$$;

revoke all on function public.wms_can_write() from public, anon;
grant execute on function public.wms_can_write() to authenticated;

-- 2. Tulis data operasional: wajib punya izin menulis & sesuai peran divisi (akun backup ditolak)
drop policy if exists "WMS store insert" on public.wms_store;
create policy "WMS store insert"
  on public.wms_store for insert to authenticated
  with check (
    (select public.wms_is_admin())
    or (
      (select public.wms_can_write())
      and (
        (collection = 'sjs' and (select public.wms_has_role(array['inbound'])))
        or (collection = 'rolls' and (select public.wms_has_role(array['inbound','rak','retur'])))
        or (collection = 'orders' and (select public.wms_has_role(array['picker'])))
        or (collection in ('opname','opscan') and (select public.wms_has_role(array['opname'])))
        or (collection = 'retur' and (select public.wms_has_role(array['retur'])))
        or (collection in ('log','meta'))
      )
    )
  );

drop policy if exists "WMS store update" on public.wms_store;
create policy "WMS store update"
  on public.wms_store for update to authenticated
  using (
    (select public.wms_is_admin())
    or (
      (select public.wms_can_write())
      and (
        (collection = 'sjs' and (select public.wms_has_role(array['inbound'])))
        or (collection = 'rolls' and (select public.wms_has_role(array['inbound','rak','picker','checker','muat','opname','retur'])))
        or (collection = 'orders' and (select public.wms_has_role(array['picker','checker','invoice','muat'])))
        or (collection in ('opname','opscan') and (select public.wms_has_role(array['opname'])))
        or (collection = 'retur' and (select public.wms_has_role(array['retur'])))
        or (collection = 'meta')
      )
    )
  )
  with check (
    (select public.wms_is_admin())
    or (
      (select public.wms_can_write())
      and (
        (collection = 'sjs' and (select public.wms_has_role(array['inbound'])))
        or (collection = 'rolls' and (select public.wms_has_role(array['inbound','rak','picker','checker','muat','opname','retur'])))
        or (collection = 'orders' and (select public.wms_has_role(array['picker','checker','invoice','muat'])))
        or (collection in ('opname','opscan') and (select public.wms_has_role(array['opname'])))
        or (collection = 'retur' and (select public.wms_has_role(array['retur'])))
        or (collection = 'meta')
      )
    )
  );

-- 3. Upload file foto/PDF: wajib punya izin menulis
drop policy if exists "WMS files insert" on storage.objects;
create policy "WMS files insert"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'wms-files' and (select public.wms_can_write()));

drop policy if exists "WMS files update" on storage.objects;
create policy "WMS files update"
  on storage.objects for update to authenticated
  using (bucket_id = 'wms-files' and (select public.wms_can_write()))
  with check (bucket_id = 'wms-files' and (select public.wms_can_write()));

-- 4. Kunci penomoran: wajib punya izin menulis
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
  if not public.wms_can_write() then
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

revoke all on function public.wms_try_lock(text, text, integer) from public, anon;
grant execute on function public.wms_try_lock(text, text, integer) to authenticated;

-- 5. Setelah membuat akun backup di Authentication -> Users, beri peran 'backup'
--    (GANTI email di bawah ini dengan email akun backup Anda, lalu hapus tanda -- dan jalankan):
-- insert into public.wms_staff (id, roles, is_admin)
-- select id, '{backup}', false from auth.users where lower(email) = lower('backup.wms@contoh.com')
-- on conflict (id) do update set roles = '{backup}', is_admin = false;
