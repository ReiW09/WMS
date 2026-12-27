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

## Backup otomatis ke Google Sheets

Backup berjalan di server Google (Apps Script), jadi tetap jalan walau aplikasi WMS tidak dibuka:
- **Setiap 15 menit**: satu spreadsheet diperbarui, dengan satu tab per divisi: Inbound, Rak & Stok, Rekap Stok, Picker, Checker, Invoice, Muat, Retur, Opname, Mutasi, plus tab Info (waktu backup terakhir dan status).
- **Setiap hari sekitar jam 23.00**: salinan spreadsheet disimpan sebagai arsip `WMS Backup YYYY-MM-DD` di folder Google Drive `WMS Backup Arsip`. Arsip yang lebih tua dari 90 hari dibuang otomatis.

Cara pasang:

1. **Buat akun backup khusus (hanya-baca).** Di Supabase **Authentication → Users → Add user → Create new user**, isi email (contoh `backup.wms@gmail.com`) dan password kuat, centang **Auto Confirm User**.
2. **Jalankan `supabase-backup-role.sql`** di SQL Editor, lalu jalankan bagian paling bawahnya (ganti email) untuk memberi akun itu peran `backup`. Akun ini bisa membaca semua data, tetapi tidak bisa mengubah apa pun.
3. **Buat Google Spreadsheet baru** (misalnya bernama `WMS Backup`). Buka **File → Settings**, atur **Time zone** ke `(GMT+07:00) Jakarta`.
4. Buka **Extensions → Apps Script**. Hapus isi `Code.gs`, tempel seluruh isi `backup/wms-backup.gs`, lalu simpan.
5. Di Apps Script, buka **Project Settings (ikon roda gigi) → Script Properties → Add script property**, isi:

   | Property | Nilai |
   |---|---|
   | `SUPABASE_URL` | `https://zuohkxquruvxwjfjpzbd.supabase.co` |
   | `SUPABASE_KEY` | publishable key (sama dengan di `supabase-config.js`) |
   | `BACKUP_EMAIL` | email akun backup |
   | `BACKUP_PASSWORD` | password akun backup |
   | `ARCHIVE_KEEP_DAYS` | (opsional) jumlah hari arsip disimpan, bawaan 90 |

6. Kembali ke spreadsheet, muat ulang halaman. Muncul menu **WMS Backup** → pilih **Pasang jadwal otomatis**. Saat pertama kali, Google meminta izin (akses spreadsheet, Drive, dan koneksi ke luar); klik **Allow**.
7. Periksa tab **Info**: status harus **Berhasil**. Jika gagal, pesan error tertulis di sana, dan Google juga mengirim email notifikasi kegagalan ke pemilik spreadsheet.

Password akun backup disimpan di Script Properties, bukan di file. Jangan bagikan akses edit Apps Script ke orang lain. Spreadsheet backup bisa dibagikan sebagai **Viewer** ke kepala divisi.

## Mode lokal

File `WMS Kain Tekstil.html` masih bisa dibuka langsung dari komputer (`file://`) untuk menggunakan penyimpanan lokal browser. Data lokal tidak tersinkron dengan project Supabase.
