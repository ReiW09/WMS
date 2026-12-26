# WMS Kain Tekstil

## Setup Supabase

1. Buat project di Supabase.
2. Buka **SQL Editor**, jalankan seluruh isi `supabase-setup.sql`, lalu pastikan skrip selesai tanpa error.
3. Pada **Authentication → Providers**, aktifkan **Email** dan pendaftaran akun agar menu **Regist** dapat digunakan. Aktifkan konfirmasi email untuk memastikan alamat email valid.
4. Daftarkan akun admin pertama lewat menu **Regist** di aplikasi (atau buat di **Authentication → Users**), lalu jadikan admin melalui SQL Editor:

   ```sql
   insert into public.wms_staff (id, roles, is_admin)
   select id, '{}', true
   from auth.users
   where email = 'email-admin@example.com'
   on conflict (id) do update set is_admin = true;
   ```

5. Pastikan **Project URL** dan **publishable/anon key** dari Project Settings → API sudah terpasang di `supabase-config.js`:

   ```js
   window.WMS_SUPABASE_CONFIG = {
     url: "https://zuohkxquruvxwjfjpzbd.supabase.co",
     anonKey: "nilai-publishable-atau-anon-key"
   };
   ```

   Key publik memang dipakai browser; keamanan data ditegakkan oleh Row Level Security. Jangan pernah menaruh `service_role` key atau password di file ini.
6. Skrip `supabase-setup.sql` otomatis mengaktifkan Realtime untuk `wms_store`, `wms_staff`, `wms_regreq` serta membuat bucket Storage privat `wms-files` untuk foto dan PDF.
7. Pengguna baru yang mendaftar lewat **Regist** **belum bisa membaca data** sebelum disetujui admin. Setelah login, pengguna mengirim permintaan peran divisi, lalu admin menyetujuinya di tab **Pengguna**.
8. Workflow di `.github/workflows/pages.yml` akan mengaktifkan GitHub Pages dan deploy otomatis setiap ada push ke branch `main`.
9. URL GitHub Pages untuk repository ini adalah `https://reiw09.github.io/WMS/`. Di Supabase, buka **Authentication → URL Configuration**, atur Site URL ke URL tersebut dan tambahkan ke Redirect URLs agar konfirmasi email dan reset password berfungsi.

## Peran

- **Admin (`is_admin = true`)**: akses penuh semua divisi, pengaturan tata letak rak, data perusahaan invoice, dan persetujuan pengguna.
- **Peran per divisi** (`inbound`, `rak`, `picker`, `checker`, `invoice`, `muat`, `opname`, `laporan`, `retur`): hanya melihat dan mengoperasikan tab sesuai tugasnya.

Jika Supabase belum dikonfigurasi pada website yang di-host (`http://` / `https://`), halaman menampilkan instruksi setup alih-alih menyimpan data diam-diam di browser.

## Mode lokal

File `WMS Kain Tekstil.html` masih bisa dibuka langsung dari komputer (`file://`) untuk menggunakan penyimpanan lokal browser. Data lokal tidak tersinkron dengan project Supabase.
