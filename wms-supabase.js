(function () {
  'use strict';

  var cfg = window.WMS_SUPABASE_CONFIG || null;
  var hasCfg = !!(cfg && cfg.url && cfg.anonKey &&
    String(cfg.url).indexOf('YOUR_') === -1 &&
    String(cfg.anonKey).indexOf('nilai-') === -1);
  var isHosted = location.protocol === 'http:' || location.protocol === 'https:';

  // Fallback unduhan browser standar (untuk Laporan Excel / CSV)
  var browserDownloads = {
    save: function (opts) {
      return new Promise(function (resolve, reject) {
        try {
          var mime = /\.csv$/i.test(opts.filename)
            ? 'text/csv;charset=utf-8'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
          var blob = new Blob([opts.data], { type: mime });
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = opts.filename || 'laporan.xlsx';
          document.body.appendChild(a);
          a.click();
          setTimeout(function () {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          }, 1000);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    }
  };

  function esc(x) {
    return String(x == null ? '' : x).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function mapErr(err) {
    if (!err) return { code: 'unknown', message: 'Terjadi kesalahan' };
    var code = err.code || '';
    var msg = err.message || String(err);
    if (code === '42501' || code === 'PGRST301' || /permission|denied|not allowed|row-level security/i.test(msg)) {
      return { code: 'permission_denied', message: msg };
    }
    if (err.status >= 500 || /network|fetch|timeout|failed to fetch/i.test(msg)) {
      return { code: 'unavailable', message: msg };
    }
    return { code: code || 'error', message: msg };
  }

  // Jika dibuka lewat web (bukan file://) tetapi Supabase belum dikonfigurasi
  if (!hasCfg) {
    window.WMS_BACKEND = {
      hostedUnconfigured: isHosted,
      downloads: browserDownloads,
      renderSetupGuide: function () {
        var nav = document.getElementById('nav');
        var app = document.getElementById('app');
        var mode = document.getElementById('mode');
        if (nav) nav.innerHTML = '';
        if (mode) mode.textContent = 'Supabase belum dikonfigurasi';
        if (app) {
          app.innerHTML =
            '<h2>Konfigurasi Supabase Diperlukan</h2>' +
            '<div class="card">' +
            '<p>Website ini di-host tanpa konfigurasi Supabase yang valid di <code>supabase-config.js</code>.</p>' +
            '<ol>' +
            '<li>Buat project di Supabase dan jalankan seluruh isi <code>supabase-setup.sql</code> di SQL Editor.</li>' +
            '<li>Aktifkan provider <b>Email</b> di Authentication &rarr; Providers.</li>' +
            '<li>Isi <code>url</code> dan <code>anonKey</code> (publishable key) di <code>supabase-config.js</code>.</li>' +
            '<li>Untuk mencoba mode lokal tanpa server, buka file <code>WMS Kain Tekstil.html</code> langsung dari komputer (<code>file://</code>).</li>' +
            '</ol>' +
            '</div>';
        }
      }
    };
    return;
  }

  if (!window.supabase || !window.supabase.createClient) {
    window.WMS_BACKEND = {
      hostedUnconfigured: true,
      downloads: browserDownloads,
      renderSetupGuide: function () {
        var app = document.getElementById('app');
        if (app) {
          app.innerHTML = '<div class="card"><b>Gagal memuat pustaka Supabase.</b><p class="hint">Periksa koneksi internet Anda lalu muat ulang halaman.</p></div>';
        }
      }
    };
    return;
  }

  var sb = window.supabase.createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    }
  });

  var currentSession = null;
  var currentProfile = null;
  var currentStaff = { roles: [], is_admin: false };
  var assetUrlCache = {};
  var assetFetching = {};
  var authMode = 'login'; // 'login' | 'regist' | 'forgot' | 'reset'
  var authMsg = null;
  var activeChannels = [];
  var appStarted = false;

  function setAuthMsg(text, isErr) {
    authMsg = text ? { text: text, err: !!isErr } : null;
  }

  function friendlyAuthErr(err, mode) {
    var msg = (err && err.message) ? String(err.message) : String(err || 'Terjadi kesalahan');
    var status = err && err.status;
    if (status === 429 || /rate limit|too many requests|over_email_send_rate_limit/i.test(msg)) {
      if (mode === 'forgot') {
        return 'Batas pengiriman email reset password tercapai. Tunggu sekitar 1 jam atau hubungi Admin.';
      }
      return 'Batas pendaftaran email tercapai (rate limit). Tunggu sekitar 1 jam atau hubungi Admin untuk dibuatkan akun secara manual.';
    }
    if (/security purposes|once every/i.test(msg)) {
      return 'Terlalu cepat mencoba ulang. Tunggu sekitar 60 detik lalu coba lagi.';
    }
    if (/email.*not.*authorized/i.test(msg)) {
      return 'Email ini belum diizinkan oleh layanan email bawaan. Hubungi Admin untuk dibuatkan akun secara manual.';
    }
    if (/already registered|already exists/i.test(msg)) {
      return 'Email ini sudah terdaftar. Silakan langsung masuk atau gunakan Lupa password.';
    }
    if (/invalid login credentials/i.test(msg)) {
      return 'Email atau password salah. Periksa kembali lalu coba lagi.';
    }
    if (/email not confirmed/i.test(msg)) {
      return 'Email belum dikonfirmasi. Periksa kotak masuk/spam Anda atau hubungi Admin.';
    }
    if (/password should be at least/i.test(msg)) {
      return 'Password minimal 6 karakter.';
    }
    return msg;
  }

  function renderAuthScreen() {
    var nav = document.getElementById('nav');
    var app = document.getElementById('app');
    var mode = document.getElementById('mode');
    var who = document.getElementById('who');
    if (nav) nav.innerHTML = '';
    if (who) who.innerHTML = '';
    if (mode) mode.textContent = 'Silakan masuk untuk mengakses data bersama';
    if (!app) return;

    var msgHtml = authMsg
      ? '<div class="msg' + (authMsg.err ? ' e' : '') + '" role="status">' + esc(authMsg.text) + '</div>'
      : '';

    var body = '';
    if (authMode === 'reset') {
      body =
        '<h2>Atur Ulang Password</h2>' +
        '<div class="card">' +
        '<label>Password baru (minimal 6 karakter)<input id="au_pw" type="password" autocomplete="new-password"></label>' +
        '<button class="btn" id="au_btn">Simpan password baru</button>' +
        '</div>';
    } else if (authMode === 'forgot') {
      body =
        '<h2>Lupa Password</h2>' +
        '<div class="card">' +
        '<p class="hint">Masukkan email akun Anda untuk menerima tautan reset password.</p>' +
        '<label>Email<input id="au_em" type="email" autocomplete="email"></label>' +
        '<button class="btn" id="au_btn">Kirim tautan reset</button> ' +
        '<button class="btn g" id="au_to_login">Kembali ke Masuk</button>' +
        '</div>';
    } else if (authMode === 'regist') {
      body =
        '<h2>Daftar Akun Baru (Regist)</h2>' +
        '<div class="card">' +
        '<p class="hint">Setelah mendaftar dan mengonfirmasi email, kirim permintaan peran divisi agar admin menyetujui akses Anda. Jika muncul batas email (rate limit), hubungi Admin untuk dibuatkan akun secara manual.</p>' +
        '<div class="grid">' +
        '<label>Nama lengkap<input id="au_nm" autocomplete="name" placeholder="Nama Anda"></label>' +
        '<label>Email<input id="au_em" type="email" autocomplete="email" placeholder="nama@contoh.com"></label>' +
        '<label>Password (min. 6 karakter)<input id="au_pw" type="password" autocomplete="new-password"></label>' +
        '</div>' +
        '<button class="btn" id="au_btn">Daftar</button> ' +
        '<button class="btn g" id="au_to_login">Sudah punya akun? Masuk</button>' +
        '</div>';
    } else {
      body =
        '<h2>Masuk ke PT BUDI AGUNG SENTOSA</h2><p class="hint" style="margin-top:0">Warehouse System</p>' +
        '<div class="card">' +
        '<div class="grid">' +
        '<label>Email<input id="au_em" type="email" autocomplete="email" placeholder="nama@contoh.com"></label>' +
        '<label>Password<input id="au_pw" type="password" autocomplete="current-password"></label>' +
        '</div>' +
        '<button class="btn" id="au_btn">Masuk</button> ' +
        '<button class="btn g" id="au_to_reg">Regist</button> ' +
        '<button class="btn g" id="au_to_fg">Lupa password</button>' +
        '</div>';
    }

    app.innerHTML = msgHtml + body;

    var btn = document.getElementById('au_btn');
    var toLogin = document.getElementById('au_to_login');
    var toReg = document.getElementById('au_to_reg');
    var toFg = document.getElementById('au_to_fg');

    if (toLogin) toLogin.onclick = function () { authMode = 'login'; setAuthMsg(null); renderAuthScreen(); };
    if (toReg) toReg.onclick = function () { authMode = 'regist'; setAuthMsg(null); renderAuthScreen(); };
    if (toFg) toFg.onclick = function () { authMode = 'forgot'; setAuthMsg(null); renderAuthScreen(); };

    function submitAuth() {
      var emEl = document.getElementById('au_em');
      var pwEl = document.getElementById('au_pw');
      var nmEl = document.getElementById('au_nm');
      var em = emEl ? emEl.value.trim() : '';
      var pw = pwEl ? pwEl.value : '';
      var nm = nmEl ? nmEl.value.trim() : '';

      if (authMode === 'login') {
        if (!em || !pw) { setAuthMsg('Isi email dan password.', true); return renderAuthScreen(); }
        btn.disabled = true;
        sb.auth.signInWithPassword({ email: em, password: pw }).then(function (res) {
          if (res.error) { setAuthMsg(friendlyAuthErr(res.error, 'login'), true); renderAuthScreen(); }
        });
      } else if (authMode === 'regist') {
        if (!nm || !em || pw.length < 6) {
          setAuthMsg('Isi nama lengkap, email, dan password minimal 6 karakter.', true);
          return renderAuthScreen();
        }
        btn.disabled = true;
        sb.auth.signUp({
          email: em,
          password: pw,
          options: {
            data: { name: nm },
            emailRedirectTo: location.href.split('#')[0]
          }
        }).then(function (res) {
          if (res.error) {
            setAuthMsg(friendlyAuthErr(res.error, 'regist'), true);
            renderAuthScreen();
          } else if (res.data && !res.data.session) {
            authMode = 'login';
            setAuthMsg('Pendaftaran berhasil. Periksa email Anda untuk konfirmasi sebelum masuk.', false);
            renderAuthScreen();
          }
        });
      } else if (authMode === 'forgot') {
        if (!em) { setAuthMsg('Isi email Anda.', true); return renderAuthScreen(); }
        btn.disabled = true;
        sb.auth.resetPasswordForEmail(em, {
          redirectTo: location.href.split('#')[0]
        }).then(function (res) {
          if (res.error) setAuthMsg(friendlyAuthErr(res.error, 'forgot'), true);
          else setAuthMsg('Tautan reset password dikirim ke email Anda.', false);
          renderAuthScreen();
        });
      } else if (authMode === 'reset') {
        if (pw.length < 6) { setAuthMsg('Password baru minimal 6 karakter.', true); return renderAuthScreen(); }
        btn.disabled = true;
        sb.auth.updateUser({ password: pw }).then(function (res) {
          if (res.error) {
            setAuthMsg(friendlyAuthErr(res.error, 'reset'), true);
            renderAuthScreen();
          } else {
            authMode = 'login';
            setAuthMsg('Password berhasil diperbarui.', false);
            if (currentSession) startApp(); else renderAuthScreen();
          }
        });
      }
    }

    if (btn) btn.onclick = submitAuth;
    ['au_em', 'au_pw', 'au_nm'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.onkeydown = function (e) { if (e.key === 'Enter') submitAuth(); };
    });
  }

  function makeDocWrapper(id, dataObj, pending) {
    return {
      id: id,
      exists: dataObj != null,
      data: function () { return dataObj; },
      metadata: { hasPendingWrites: !!pending }
    };
  }

  function makeSnapshot(rowsMap, changes) {
    var docs = Object.keys(rowsMap).map(function (id) {
      return makeDocWrapper(id, rowsMap[id], false);
    });
    return {
      docs: docs,
      docChanges: function () { return changes || []; }
    };
  }

  function rowToObj(coll, row) {
    if (!row) return null;
    if (coll === 'staff') return { id: row.id, roles: row.roles || [], is_admin: !!row.is_admin };
    if (coll === 'regreq') return { id: row.id, roles: row.roles || [], note: row.note || '', w: row.w || '', ts: row.ts || 0, st: row.st || 'pending' };
    return row.data;
  }

  var PAGE_SIZE = 1000;

  function fetchCollectionRows(coll, orderTsDesc, limitN) {
    var all = [];
    var target = (limitN && limitN > 0) ? limitN : Infinity;

    function buildQuery(from, to) {
      if (coll === 'staff') {
        return sb.from('wms_staff')
          .select('id, roles, is_admin')
          .order('id', { ascending: true })
          .range(from, to);
      }
      if (coll === 'regreq') {
        return sb.from('wms_regreq')
          .select('id, roles, note, w, ts, st')
          .order('id', { ascending: true })
          .range(from, to);
      }
      var q = sb.from('wms_store')
        .select('id, data')
        .eq('collection', coll);
      if (orderTsDesc) {
        q = q.order('updated_at', { ascending: false }).order('id', { ascending: false });
      } else {
        q = q.order('id', { ascending: true });
      }
      return q.range(from, to);
    }

    function loadPage(offset) {
      var remaining = target - all.length;
      if (remaining <= 0) {
        return Promise.resolve({ data: all, error: null });
      }
      var step = Math.min(PAGE_SIZE, remaining);
      return buildQuery(offset, offset + step - 1).then(function (res) {
        if (res.error) return { data: null, error: res.error };
        var batch = res.data || [];
        for (var i = 0; i < batch.length; i++) all.push(batch[i]);
        if (batch.length < step || all.length >= target) {
          return { data: all, error: null };
        }
        return loadPage(offset + batch.length);
      });
    }

    return loadPage(0);
  }

  function subscribeCollection(coll, orderTsDesc, limitN, cb, errCb) {
    var rowsMap = {};
    var table = coll === 'staff' ? 'wms_staff' : (coll === 'regreq' ? 'wms_regreq' : 'wms_store');
    var filter = table === 'wms_store' ? 'collection=eq.' + coll : undefined;

    fetchCollectionRows(coll, orderTsDesc, limitN).then(function (res) {
      if (res.error) {
        if (errCb) errCb(mapErr(res.error));
        return;
      }
      var list = res.data || [];
      if (orderTsDesc) {
        list.sort(function (a, b) {
          return ((b.data && b.data.ts) || 0) - ((a.data && a.data.ts) || 0);
        });
      }
      var changes = [];
      list.forEach(function (row) {
        var obj = rowToObj(coll, row);
        rowsMap[row.id] = obj;
        changes.push({ type: 'added', doc: makeDocWrapper(row.id, obj, false) });
      });
      cb(makeSnapshot(rowsMap, changes));
    });

    var chName = 'wms_' + coll + '_' + Math.random().toString(36).slice(2, 8);
    var opts = { event: '*', schema: 'public', table: table };
    if (filter) opts.filter = filter;

    var ch = sb.channel(chName).on('postgres_changes', opts, function (payload) {
      var ev = payload.eventType;
      var row = ev === 'DELETE' ? payload.old : payload.new;
      if (!row || !row.id) return;
      if (ev === 'DELETE') {
        var oldObj = rowsMap[row.id];
        delete rowsMap[row.id];
        cb(makeSnapshot(rowsMap, [{ type: 'removed', doc: makeDocWrapper(row.id, oldObj || { id: row.id }, false) }]));
      } else {
        var newObj = rowToObj(coll, row);
        var existed = Object.prototype.hasOwnProperty.call(rowsMap, row.id);
        rowsMap[row.id] = newObj;
        if (coll === 'staff' && currentSession && row.id === currentSession.user.id) {
          currentStaff = { roles: newObj.roles || [], is_admin: !!newObj.is_admin };
        }
        cb(makeSnapshot(rowsMap, [{ type: existed ? 'modified' : 'added', doc: makeDocWrapper(row.id, newObj, false) }]));
      }
    }).subscribe();

    activeChannels.push(ch);
  }

  function buildCollectionQuery(coll, orderTsDesc, limitN) {
    return {
      orderBy: function (_field, dir) {
        return buildCollectionQuery(coll, dir === 'desc', limitN);
      },
      limit: function (n) {
        return buildCollectionQuery(coll, orderTsDesc, n);
      },
      get: function () {
        return fetchCollectionRows(coll, orderTsDesc, limitN).then(function (res) {
          if (res.error) throw mapErr(res.error);
          var map = {};
          (res.data || []).forEach(function (row) {
            map[row.id] = rowToObj(coll, row);
          });
          return makeSnapshot(map, []);
        });
      },
      onSnapshot: function (cb, errCb) {
        subscribeCollection(coll, orderTsDesc, limitN, cb, errCb);
      }
    };
  }

  var dbAdapter = {
    collection: function (coll) {
      return buildCollectionQuery(coll, false, null);
    },
    doc: function (path) {
      var idx = path.indexOf('/');
      var coll = path.slice(0, idx);
      var docId = path.slice(idx + 1);
      return {
        get: function () {
          if (coll === 'staff') {
            return sb.from('wms_staff').select('id, roles, is_admin').eq('id', docId).maybeSingle().then(function (res) {
              if (res.error) throw mapErr(res.error);
              return makeDocWrapper(docId, res.data ? rowToObj('staff', res.data) : null, false);
            });
          }
          if (coll === 'regreq') {
            return sb.from('wms_regreq').select('id, roles, note, w, ts, st').eq('id', docId).maybeSingle().then(function (res) {
              if (res.error) throw mapErr(res.error);
              return makeDocWrapper(docId, res.data ? rowToObj('regreq', res.data) : null, false);
            });
          }
          return sb.from('wms_store').select('id, data').eq('collection', coll).eq('id', docId).maybeSingle().then(function (res) {
            if (res.error) throw mapErr(res.error);
            return makeDocWrapper(docId, res.data ? res.data.data : null, false);
          });
        },
        set: function (obj) {
          if (coll === 'staff') {
            return sb.from('wms_staff').select('is_admin').eq('id', docId).maybeSingle().then(function (cur) {
              var payload = {
                id: docId,
                roles: obj.roles || [],
                is_admin: obj.is_admin !== undefined ? !!obj.is_admin : !!(cur.data && cur.data.is_admin)
              };
              return sb.from('wms_staff').upsert(payload, { onConflict: 'id' });
            }).then(function (res) {
              if (res.error) throw mapErr(res.error);
            });
          }
          if (coll === 'regreq') {
            return sb.from('wms_regreq').upsert({
              id: docId,
              roles: obj.roles || [],
              note: obj.note || '',
              w: obj.w || '',
              ts: obj.ts || Date.now(),
              st: obj.st || 'pending'
            }, { onConflict: 'id' }).then(function (res) {
              if (res.error) throw mapErr(res.error);
            });
          }
          if (coll === 'log') {
            return sb.from('wms_store').insert({
              collection: coll,
              id: docId,
              data: obj
            }).then(function (res) {
              if (res.error && res.error.code !== '23505') throw mapErr(res.error);
            });
          }
          return sb.from('wms_store').upsert({
            collection: coll,
            id: docId,
            data: obj
          }, { onConflict: 'collection,id' }).then(function (res) {
            if (res.error) throw mapErr(res.error);
          });
        },
        delete: function () {
          var q = coll === 'staff'
            ? sb.from('wms_staff').delete().eq('id', docId)
            : (coll === 'regreq'
              ? sb.from('wms_regreq').delete().eq('id', docId)
              : sb.from('wms_store').delete().eq('collection', coll).eq('id', docId));
          return q.then(function (res) {
            if (res.error) throw mapErr(res.error);
          });
        },
        onSnapshot: function (cb, errCb) {
          var emit = function () {
            sb.from('wms_store').select('id, data').eq('collection', coll).eq('id', docId).maybeSingle().then(function (res) {
              if (res.error) { if (errCb) errCb(mapErr(res.error)); return; }
              cb(makeDocWrapper(docId, res.data ? res.data.data : null, false));
            });
          };
          emit();
          var ch = sb.channel('wms_doc_' + coll + '_' + docId + '_' + Math.random().toString(36).slice(2, 6))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'wms_store', filter: 'collection=eq.' + coll }, function (payload) {
              var row = payload.eventType === 'DELETE' ? payload.old : payload.new;
              if (!row || row.id !== docId) return;
              cb(makeDocWrapper(docId, payload.eventType === 'DELETE' ? null : row.data, false));
            }).subscribe();
          activeChannels.push(ch);
        },
        acquire: function (opts) {
          return sb.rpc('wms_try_lock', {
            p_name: docId,
            p_holder: (opts && opts.holder) || 'u',
            p_ttl_ms: (opts && opts.ttlMs) || 3000
          }).then(function (res) {
            if (res.error) throw mapErr(res.error);
            return { acquired: !!res.data };
          });
        },
        release: function (opts) {
          return sb.rpc('wms_release_lock', {
            p_name: docId,
            p_holder: (opts && opts.holder) || 'u'
          }).then(function () { }, function () { });
        }
      };
    }
  };

  var userAdapter = {
    id: function () { return Promise.resolve(currentSession ? currentSession.user.id : ''); },
    me: function () {
      var u = currentSession && currentSession.user;
      var nm = (currentProfile && currentProfile.name) || (u && u.email) || '';
      return Promise.resolve(u ? { id: u.id, name: nm, email: u.email || '' } : null);
    },
    isOwner: function () { return Promise.resolve(!!currentStaff.is_admin); },
    canEdit: function () { return Promise.resolve(!!currentStaff.is_admin); },
    can: function (perm) {
      if (perm === 'data.write') {
        var writable = (currentStaff.roles || []).filter(function (r) { return r !== 'backup'; });
        return Promise.resolve(!!(currentStaff.is_admin || writable.length > 0));
      }
      return Promise.resolve(true);
    },
    profiles: function (ids) {
      if (!ids || !ids.length) return Promise.resolve({});
      return sb.from('wms_profiles').select('id, name, email').in('id', ids).then(function (res) {
        var out = {};
        if (res.data) {
          res.data.forEach(function (p) {
            out[p.id] = { id: p.id, name: p.name || p.email || 'Pengguna' };
          });
        }
        return out;
      });
    },
    search: function (q) {
      var term = String(q || '').trim().replace(/[,%()]/g, '');
      if (!term) return Promise.resolve([]);
      return sb.from('wms_profiles')
        .select('id, name, email')
        .or('name.ilike.%' + term + '%,email.ilike.%' + term + '%')
        .limit(20)
        .then(function (res) {
          if (res.error || !res.data) return [];
          return res.data.map(function (p) {
            return {
              id: p.id,
              name: (p.name || p.email) + (p.name && p.email ? ' (' + p.email + ')' : '')
            };
          });
        });
    }
  };

  var assetsAdapter = {
    upload: function (blob, opts) {
      var mime = (opts && opts.type) || 'image/jpeg';
      var ext = mime === 'application/pdf' ? 'pdf' : 'jpg';
      var id = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10) + '.' + ext;
      return sb.storage.from('wms-files').upload(id, blob, { contentType: mime, upsert: true }).then(function (res) {
        if (res.error) throw mapErr(res.error);
        return sb.storage.from('wms-files').createSignedUrl(id, 3600);
      }).then(function (sres) {
        if (sres.error) throw mapErr(sres.error);
        var url = sres.data.signedUrl;
        assetUrlCache[id] = { url: url, exp: Date.now() + 3300000 };
        return { id: id, url: url };
      });
    },
    resolve: function (id, cb) {
      if (!id || id.indexOf('F') === 0) return;
      var cached = assetUrlCache[id];
      if (cached && cached.exp > Date.now()) {
        if (cb) cb(cached.url);
        return;
      }
      if (assetFetching[id]) return;
      assetFetching[id] = true;
      sb.storage.from('wms-files').createSignedUrl(id, 3600).then(function (res) {
        delete assetFetching[id];
        if (res.data && res.data.signedUrl) {
          assetUrlCache[id] = { url: res.data.signedUrl, exp: Date.now() + 3300000 };
          if (cb) cb(res.data.signedUrl);
        }
      }, function () {
        delete assetFetching[id];
      });
    }
  };

  function cleanupChannels() {
    while (activeChannels.length) {
      try { sb.removeChannel(activeChannels.pop()); } catch (e) { }
    }
  }

  function ensureLogoutBtn() {
    var hdr = document.querySelector('header');
    if (!hdr || document.getElementById('wms_logout_btn')) return;
    var btn = document.createElement('button');
    btn.id = 'wms_logout_btn';
    btn.className = 'btn g noprint';
    btn.style.cssText = 'margin-top:6px;padding:5px 10px;font-size:12.5px';
    btn.textContent = 'Keluar';
    btn.onclick = function () {
      cleanupChannels();
      sb.auth.signOut().then(function () { location.reload(); });
    };
    hdr.appendChild(btn);
  }

  function loadUserMetaAndStart() {
    if (!currentSession) return;
    var uid = currentSession.user.id;
    Promise.all([
      sb.from('wms_profiles').select('id, name, email').eq('id', uid).maybeSingle(),
      sb.from('wms_staff').select('id, roles, is_admin').eq('id', uid).maybeSingle()
    ]).then(function (res) {
      currentProfile = res[0].data || { id: uid, name: '', email: currentSession.user.email || '' };
      currentStaff = res[1].data || { roles: [], is_admin: false };
      ensureLogoutBtn();
      if (!appStarted) {
        appStarted = true;
        if (typeof window.initShared === 'function') window.initShared();
      }
    });
  }

  function startApp() {
    loadUserMetaAndStart();
  }

  var securityAdapter = {
    hasPin: function () {
      return sb.rpc('wms_has_inbound_pin').then(function (res) {
        if (res.error) throw mapErr(res.error);
        return !!res.data;
      });
    },
    verifyPin: function (pin) {
      return sb.rpc('wms_verify_inbound_pin', { p_pin: String(pin || '') }).then(function (res) {
        if (res.error) throw mapErr(res.error);
        return !!res.data;
      });
    },
    setPin: function (pin) {
      return sb.rpc('wms_set_inbound_pin', { p_pin: String(pin || '') }).then(function (res) {
        if (res.error) throw mapErr(res.error);
        return res.data || { configured: true };
      });
    }
  };

  window.WMS_BACKEND = {
    hostedUnconfigured: false,
    db: dbAdapter,
    user: userAdapter,
    assets: assetsAdapter,
    security: securityAdapter,
    downloads: browserDownloads,
    isAuthenticated: function () { return !!currentSession; },
    showAuth: renderAuthScreen
  };

  sb.auth.onAuthStateChange(function (event, session) {
    currentSession = session || null;
    if (event === 'PASSWORD_RECOVERY') {
      authMode = 'reset';
      setAuthMsg('Masukkan password baru untuk akun Anda.', false);
      renderAuthScreen();
      return;
    }
    if (currentSession) {
      if (authMode !== 'reset') startApp();
    } else {
      cleanupChannels();
      appStarted = false;
      renderAuthScreen();
    }
  });
})();
