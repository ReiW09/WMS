/**
 * WMS Kain Tekstil - Backup otomatis ke Google Sheets
 *
 * - Backup setiap 15 menit: setiap tab divisi ditimpa dengan data terbaru.
 * - Arsip harian (jam 23.00): salinan spreadsheet per tanggal di folder Google Drive "WMS Backup Arsip".
 *
 * Cara pasang: lihat README.md bagian "Backup otomatis ke Google Sheets".
 * Script Properties yang wajib diisi (Project Settings -> Script Properties):
 *   SUPABASE_URL      contoh: https://zuohkxquruvxwjfjpzbd.supabase.co
 *   SUPABASE_KEY      publishable / anon key (sama dengan di supabase-config.js)
 *   BACKUP_EMAIL      email akun backup (peran 'backup', hanya-baca)
 *   BACKUP_PASSWORD   password akun backup
 * Opsional:
 *   ARCHIVE_KEEP_DAYS jumlah hari arsip disimpan (bawaan 90)
 */

var TABS = ['Info', 'Inbound', 'Rak & Stok', 'Rekap Stok', 'Picker', 'Checker', 'Invoice', 'Muat', 'Retur', 'Opname', 'Mutasi'];
var YD = 0.9144;

/* ---------- Menu & jadwal ---------- */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('WMS Backup')
    .addItem('Backup sekarang', 'backupNow')
    .addItem('Buat arsip harian sekarang', 'archiveDaily')
    .addSeparator()
    .addItem('Pasang jadwal otomatis (15 menit + arsip harian)', 'pasangJadwal')
    .addItem('Hapus jadwal otomatis', 'hapusJadwal')
    .addToUi();
}

function pasangJadwal() {
  hapusJadwal();
  ScriptApp.newTrigger('backupNow').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('archiveDaily').timeBased().everyDays(1).atHour(23).create();
  backupNow();
  toast_('Jadwal terpasang: backup tiap 15 menit dan arsip harian sekitar jam 23.00.');
}

function hapusJadwal() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'backupNow' || f === 'archiveDaily') ScriptApp.deleteTrigger(t);
  });
}

function toast_(msg) {
  try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, 'WMS Backup', 8); } catch (e) { }
}

/* ---------- Koneksi Supabase ---------- */

function cfg_() {
  var p = PropertiesService.getScriptProperties();
  var c = {
    url: String(p.getProperty('SUPABASE_URL') || '').replace(/\/+$/, ''),
    key: p.getProperty('SUPABASE_KEY') || '',
    email: p.getProperty('BACKUP_EMAIL') || '',
    pass: p.getProperty('BACKUP_PASSWORD') || '',
    keep: Number(p.getProperty('ARCHIVE_KEEP_DAYS') || 90)
  };
  if (!c.url || !c.key || !c.email || !c.pass) {
    throw new Error('Script Properties belum lengkap. Isi SUPABASE_URL, SUPABASE_KEY, BACKUP_EMAIL, dan BACKUP_PASSWORD.');
  }
  return c;
}

function login_(c) {
  var r = UrlFetchApp.fetch(c.url + '/auth/v1/token?grant_type=password', {
    method: 'post',
    contentType: 'application/json',
    headers: { apikey: c.key },
    payload: JSON.stringify({ email: c.email, password: c.pass }),
    muteHttpExceptions: true
  });
  if (r.getResponseCode() !== 200) {
    throw new Error('Login akun backup gagal (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 200));
  }
  return JSON.parse(r.getContentText()).access_token;
}

function fetchAll_(c, tok, path) {
  var out = [], step = 1000, off = 0;
  for (;;) {
    var sep = path.indexOf('?') < 0 ? '?' : '&';
    var r = UrlFetchApp.fetch(c.url + '/rest/v1/' + path + sep + 'limit=' + step + '&offset=' + off, {
      headers: { apikey: c.key, Authorization: 'Bearer ' + tok },
      muteHttpExceptions: true
    });
    if (r.getResponseCode() >= 300) {
      throw new Error('Gagal membaca data (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 200));
    }
    var a = JSON.parse(r.getContentText());
    out = out.concat(a);
    if (a.length < step) break;
    off += step;
  }
  return out;
}

function loadData_() {
  var c = cfg_(), tok = login_(c);
  var rows = fetchAll_(c, tok, 'wms_store?select=collection,id,data&order=collection.asc,id.asc');
  var S = { sjs: [], rolls: [], orders: [], log: [], opname: [], retur: [] };
  rows.forEach(function (r) { if (S[r.collection]) S[r.collection].push(r.data); });
  var PN = {};
  fetchAll_(c, tok, 'wms_profiles?select=id,name,email&order=id.asc').forEach(function (p) {
    PN[p.id] = p.name || p.email || 'Pengguna';
  });
  S.PN = PN;
  S.total = rows.length;
  return S;
}

/* ---------- Helper (sama dengan aplikasi) ---------- */

function U_(x) { return (x && x.u) || 'Meter'; }
function lb_(x) { return (x.kode ? x.kode + ' - ' : '') + x.kain + (x.warna && x.warna !== '-' ? ', ' + x.warna : ''); }
function r2_(x) { return Math.round(x * 100) / 100; }
function conv_(q, f, t) { if (f === t) return q; if (f === 'Yard' && t === 'Meter') return q * YD; if (f === 'Meter' && t === 'Yard') return q / YD; return q; }
function eqn_(q, u, t) { return (u === 'Kg' || u === t) ? (u === t ? q : '') : r2_(conv_(q, u, t)); }
function itemsOf_(s) { return s.items || [{ kode: '', kain: s.kain, warna: s.warna, lot: s.lot, roll: s.roll, qty: s.meter, u: s.u || 'Meter' }]; }

function ctx_(S) {
  var R = {};
  S.rolls.forEach(function (r) { R[r.id] = r; });
  var nm = function (id) { return id ? (S.PN[id] || 'Pengguna') : ''; };
  var tot = function (o) { return r2_((o.rolls || []).reduce(function (a, id) { return a + (R[id] ? R[id].m : 0); }, 0)); };
  var BU = function (o) { return o.bu || o.mu || U_(o); };
  var bqty = function (o) { return r2_(conv_(tot(o), U_(o), BU(o))); };
  return { R: R, nm: nm, tot: tot, BU: BU, bqty: bqty };
}

var ST_ROLL = { receiving: 'Menunggu rak', instock: 'Tersedia', reserved: 'Dialokasikan', picked: 'Sudah diambil', shipped: 'Terkirim', hilang: 'Hilang (opname)', rusak: 'Rusak / karantina', retur_sup: 'Diretur ke supplier', dibuang: 'Dibuang' };

/* ---------- Isi tiap tab divisi ---------- */

function tabInbound_(S, X) {
  var a = [['No. IN', 'No. SJ', 'Supplier', 'Tgl Terima', 'Kode Barang', 'Nama Barang', 'Warna', 'Lot', 'Roll di SJ', 'Qty di SJ', 'Satuan', 'Roll Diterima', 'Qty Diterima', 'Selisih Roll', 'Selisih Qty', 'Status SJ', 'Diterima Oleh']];
  S.sjs.forEach(function (s) {
    itemsOf_(s).forEach(function (x) {
      var rr = S.rolls.filter(function (r) { return r.sj === s.no && (r.kode || '') === (x.kode || '') && r.kain === x.kain && (r.warna || '') === (x.warna || '') && (r.lot || '') === (x.lot || ''); });
      var q = 0; rr.forEach(function (r) { q += r.m; });
      var got = s.status === 'diterima';
      a.push([s.inNo || '', s.no, s.sup || '', s.rcvW || '', x.kode || '', x.kain, x.warna || '', x.lot || '', x.roll, x.qty, U_(x),
        got ? rr.length : '', got ? r2_(q) : '', got ? rr.length - x.roll : '', got ? r2_(q - x.qty) : '',
        s.status === 'cek' ? 'Menunggu cek' : got ? 'Diterima' : 'Ditolak', X.nm(s.by)]);
    });
  });
  return a;
}

function tabStok_(S) {
  var a = [['Roll', 'Kode Barang', 'Nama Barang', 'Warna', 'Lot', 'Qty', 'Satuan', 'Rak', 'Status', 'No. IN', 'No. SJ', 'No. Order', 'Qty Setara Meter', 'Qty Setara Yard']];
  S.rolls.slice().sort(function (x, y) { return x.id > y.id ? 1 : -1; }).forEach(function (r) {
    a.push([r.id, r.kode || '', r.kain, r.warna || '', r.lot || '', r.m, U_(r), r.rak || '', ST_ROLL[r.st] || r.st, r.inNo || '', r.sj || '', r.ord || '', eqn_(r.m, U_(r), 'Meter'), eqn_(r.m, U_(r), 'Yard')]);
  });
  return a;
}

function tabRekap_(S) {
  var g = {}, ks = [];
  S.rolls.forEach(function (r) {
    if (r.st !== 'instock' && r.st !== 'reserved') return;
    var k = [r.kode || '', r.kain, r.warna || '', U_(r)].join('|');
    if (!g[k]) { g[k] = { kode: r.kode || '', kain: r.kain, warna: r.warna || '', u: U_(r), a: 0, aq: 0, b: 0, bq: 0, rk: {} }; ks.push(k); }
    var x = g[k];
    if (r.st === 'instock') { x.a++; x.aq += r.m; } else { x.b++; x.bq += r.m; }
    if (r.rak) x.rk[r.rak] = 1;
  });
  ks.sort();
  var a = [['Kode Barang', 'Nama Barang', 'Warna', 'Satuan', 'PCS Tersedia', 'Qty Tersedia', 'PCS Dialokasikan', 'Qty Dialokasikan', 'Total PCS', 'Total Qty', 'Jumlah Rak', 'Total Setara Meter', 'Total Setara Yard']];
  ks.forEach(function (k) {
    var x = g[k], tq = r2_(x.aq + x.bq);
    a.push([x.kode, x.kain, x.warna, x.u, x.a, r2_(x.aq), x.b, r2_(x.bq), x.a + x.b, tq, Object.keys(x.rk).length, eqn_(tq, x.u, 'Meter'), eqn_(tq, x.u, 'Yard')]);
  });
  return a;
}

function tabPicker_(S, X) {
  var a = [['No. Order', 'No. PO', 'Packing List', 'Pelanggan', 'Alamat', 'Nama Barang', 'Qty Dipesan', 'Satuan Pesanan', 'Qty Stok Dialokasikan', 'Satuan Stok', 'PCS Total', 'PCS Sudah Diambil', 'PCS Belum Diambil', 'Rak Asal', 'Status Order', 'Dibuat Oleh']];
  S.orders.forEach(function (o) {
    var rs = (o.rolls || []).map(function (id) { return X.R[id]; }).filter(Boolean);
    var done = rs.filter(function (r) { return r.st !== 'reserved'; }).length;
    var raks = {}; rs.forEach(function (r) { if (r.rak) raks[r.rak] = 1; });
    a.push([o.no, o.po || '', o.pl || '', o.cust || '', o.alamat || '', lb_(o), o.mq != null ? o.mq : o.m, o.mu || U_(o), X.tot(o), U_(o), rs.length, done, rs.length - done, Object.keys(raks).sort().join(', '), o.st, X.nm(o.by)]);
  });
  return a;
}

function tabChecker_(S, X) {
  var a = [['No. Order', 'No. PO', 'Packing List', 'Pelanggan', 'Nama Barang', 'PCS', 'Qty', 'Satuan', 'Status Order', 'Dicek Oleh', 'Jumlah Perubahan', 'Perubahan Terakhir', 'Alasan Terakhir']];
  S.orders.filter(function (o) { return o.st !== 'Baru' && o.st !== 'Batal'; }).forEach(function (o) {
    var e = (o.edits || [])[0] || {};
    a.push([o.no, o.po || '', o.pl || '', o.cust || '', lb_(o), (o.rolls || []).length, X.tot(o), U_(o), o.st, X.nm(o.chkBy), (o.edits || []).length, e.ch || '', e.ket || '']);
  });
  return a;
}

function tabInvoice_(S, X) {
  var a = [['No. Invoice', 'Tanggal', 'No. Order', 'No. PO', 'Packing List', 'Pelanggan', 'Alamat', 'Kode Barang', 'Nama Barang', 'PCS', 'Qty', 'Satuan', 'Harga per Satuan', 'Subtotal', 'PPN %', 'PPN', 'Total', 'Pembayaran', 'No. Bukti Bayar', 'Status', 'Diterbitkan Oleh']];
  S.orders.filter(function (o) { return o.inv; }).forEach(function (o) {
    var q = X.bqty(o), sub = Math.round((o.harga || 0) * q), pc = +o.ppn || 0, pp = Math.round(sub * pc / 100);
    a.push([o.inv, (o.invW || '').split(',')[0], o.no, o.po || '', o.pl || '', o.cust || '', o.alamat || '', o.kode || '', lb_(o), (o.rolls || []).length, q, X.BU(o), o.harga || 0, sub, pc, pp, sub + pp, o.st === 'Menunggu Pembayaran' ? 'Belum bayar' : (o.pay || ''), o.payRef || '', o.st, X.nm(o.invBy)]);
  });
  return a;
}

function tabMuat_(S, X) {
  var a = [['No. SJ Keluar', 'Tanggal', 'Jam Berangkat', 'Pengirim', 'No. Plat', 'No. Invoice', 'No. PO', 'Packing List', 'Pelanggan', 'Alamat', 'Kode Barang', 'Nama Barang', 'PCS', 'Qty', 'Satuan', 'Dimuat Oleh', 'Roll Di-scan', 'Verifikasi Scan']];
  S.orders.filter(function (o) { return o.st === 'Dimuat'; }).forEach(function (o) {
    a.push([o.sjk || '', o.muatW || '', o.jam || '', o.sopir || '', o.plat || '', o.inv || '', o.po || '', o.pl || '', o.cust || '', o.alamat || '', o.kode || '', lb_(o), (o.rolls || []).length, X.tot(o), U_(o), X.nm(o.muatBy), o.vf ? o.vf.n : '', o.vf ? (o.vf.ovr ? 'Tanpa verifikasi lengkap: ' + o.vf.ovr : 'Lengkap') : '']);
  });
  return a;
}

function tabRetur_(S, X) {
  var a = [['No. Retur', 'Tanggal', 'Jenis', 'No. SJ Out', 'No. Order', 'No. PO', 'Packing List', 'Pelanggan / Supplier', 'Roll', 'Barang', 'Lot', 'Qty', 'Satuan', 'Kondisi', 'Nilai (Rp)', 'Alasan', 'Foto Fisik (file)', 'Dokumen (file)', 'Dibuat Oleh']];
  S.retur.slice().sort(function (x, y) { return (x.ts || 0) - (y.ts || 0); }).forEach(function (d) {
    (d.lines || []).forEach(function (l) {
      a.push([d.id, d.w || '', d.type === 'cust' ? 'Retur pelanggan' : 'Retur ke supplier', d.sjk || '', d.ord || '', d.po || '', d.pl || '', d.party || '', l.roll, l.b, l.lot || '', l.q, l.u, d.type === 'cust' ? (l.cond === 'rusak' ? 'Rusak' : 'Baik') : '-', l.val || 0, d.reason || '', (d.foto || []).length, (d.dok || []).length, X.nm(d.by)]);
    });
  });
  return a;
}

function tabOpname_(S, X) {
  var a = [['No. Opname', 'Tanggal', 'Status Sesi', 'Jenis', 'Roll / Kode', 'Rak Ditemukan', 'Rak Sistem', 'Barang', 'Qty', 'Disesuaikan', 'Dibuka Oleh']];
  S.opname.slice().sort(function (x, y) { return (x.ts || 0) - (y.ts || 0); }).forEach(function (x) {
    var stt = x.st === 'open' ? 'Berjalan' : x.st === 'closed' ? 'Ditutup' : 'Dibatalkan';
    var sm = x.sum, adj = x.adj ? 'Ya' : 'Tidak', by = X.nm(x.by);
    if (!sm) { a.push([x.id, x.w || '', stt, '-', '', '', '', '', '', '', by]); return; }
    sm.missing.forEach(function (m) { a.push([x.id, x.w, stt, 'Hilang', m.id, '', m.rak, m.b, m.q, adj, by]); });
    sm.moved.forEach(function (m) { a.push([x.id, x.w, stt, 'Salah rak', m.id, m.to, m.from, m.b, m.q, adj, by]); });
    sm.odd.forEach(function (m) { a.push([x.id, x.w, stt, 'Status berbeda (' + m.st + ')', m.id, m.rak, '', m.b, m.q, 'Tidak', by]); });
    sm.unknown.forEach(function (m) { a.push([x.id, x.w, stt, 'Kode tidak dikenal', m.code, m.rak, '', '', '', 'Tidak', by]); });
    if (!sm.missing.length && !sm.moved.length && !sm.odd.length && !sm.unknown.length) a.push([x.id, x.w, stt, 'Tidak ada selisih', '', '', '', '', '', adj, by]);
  });
  return a;
}

function tabMutasi_(S, X) {
  var a = [['Waktu', 'Aksi', 'Roll', 'Rak', 'Barang', 'Jumlah', 'No. PO / Ref', 'Packing List / Ref', 'Oleh']];
  S.log.slice().sort(function (x, y) { return (y.ts || 0) - (x.ts || 0); }).forEach(function (x) {
    a.push([x.w || '', x.t || '', x.roll || '', x.rak || '', x.b || '', x.q || '', x.po || '', x.pl || '', X.nm(x.by)]);
  });
  return a;
}

/* ---------- Tulis ke spreadsheet ---------- */

function cell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && /^[=+\-@]/.test(v)) return "'" + v;
  return v;
}

function writeTab_(ss, name, rows) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.clearContents();
  if (!rows.length) return 0;
  var w = rows[0].length;
  var data = rows.map(function (r) {
    var o = r.slice(0, w).map(cell_);
    while (o.length < w) o.push('');
    return o;
  });
  sh.getRange(1, 1, data.length, w).setValues(data);
  sh.getRange(1, 1, 1, w).setFontWeight('bold');
  sh.setFrozenRows(1);
  return data.length - 1;
}

function backupNow() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = ss.getSpreadsheetTimeZone();
  var now = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss');
  try {
    var S = loadData_(), X = ctx_(S);
    var res = [
      ['Inbound', tabInbound_(S, X)],
      ['Rak & Stok', tabStok_(S, X)],
      ['Rekap Stok', tabRekap_(S, X)],
      ['Picker', tabPicker_(S, X)],
      ['Checker', tabChecker_(S, X)],
      ['Invoice', tabInvoice_(S, X)],
      ['Muat', tabMuat_(S, X)],
      ['Retur', tabRetur_(S, X)],
      ['Opname', tabOpname_(S, X)],
      ['Mutasi', tabMutasi_(S, X)]
    ];
    var counts = res.map(function (x) { return [x[0], writeTab_(ss, x[0], x[1])]; });
    var info = [['Keterangan', 'Nilai'], ['Backup terakhir', now], ['Status', 'Berhasil'], ['Total dokumen dibaca', S.total]];
    if (!S.total) info.push(['Peringatan', 'Tidak ada data terbaca. Pastikan akun backup sudah diberi peran backup (lihat supabase-backup-role.sql).']);
    info.push(['', '']);
    info.push(['Tab', 'Jumlah baris data']);
    counts.forEach(function (c) { info.push(c); });
    writeTab_(ss, 'Info', info);
    orderTabs_(ss);
  } catch (e) {
    writeTab_(ss, 'Info', [['Keterangan', 'Nilai'], ['Backup terakhir (gagal)', now], ['Status', 'GAGAL'], ['Pesan error', String(e && e.message || e)]]);
    throw e;
  } finally {
    lock.releaseLock();
  }
}

function orderTabs_(ss) {
  TABS.forEach(function (name, i) {
    var sh = ss.getSheetByName(name);
    if (sh && sh.getIndex() !== i + 1) {
      ss.setActiveSheet(sh);
      ss.moveActiveSheet(i + 1);
    }
  });
}

/* ---------- Arsip harian ---------- */

function archiveFolder_() {
  var p = PropertiesService.getScriptProperties();
  var id = p.getProperty('ARCHIVE_FOLDER_ID');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { }
  }
  var f = DriveApp.createFolder('WMS Backup Arsip');
  p.setProperty('ARCHIVE_FOLDER_ID', f.getId());
  return f;
}

function archiveDaily() {
  backupNow();
  var c = cfg_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = ss.getSpreadsheetTimeZone();
  var day = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var folder = archiveFolder_();
  var name = 'WMS Backup ' + day;
  var old = folder.getFilesByName(name);
  while (old.hasNext()) old.next().setTrashed(true);
  DriveApp.getFileById(ss.getId()).makeCopy(name, folder);
  var cutoff = new Date(Date.now() - c.keep * 86400000);
  var it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    if (f.getName().indexOf('WMS Backup ') === 0 && f.getDateCreated() < cutoff) f.setTrashed(true);
  }
  toast_('Arsip harian dibuat: ' + name);
}
