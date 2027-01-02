// Partner-sync voor de iPhone/webversie — exact hetzelfde protocol als
// Android v1.1 (ShareCode.java + MainActivity sync):
// korte deelcode (8 tekens) -> versleutelde verwijzing in een vast
// register-document op npoint.io -> lange token -> lijst versleuteld
// (AES-256-GCM, sleutel = SHA-256("ik-wordt-er-moe-van:"+token)).
// Registersleutel = PBKDF2-HMAC-SHA256(code, "ik-wordt-er-moe-van-lookup",
// 600000) als hex; entry-data = AES-256-GCM met sleutel PBKDF2(code,
// salt-bytes, 600000), 12-byte IV vóór de ciphertext, plaintext = token.
(function () {
  'use strict';
  var DIRECTORY_TOKEN = '79f38f67cb76d53f8733';
  var CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  var KDF_ITERATIONS = 600000;
  var LS_CODE = 'ik_wordt_er_moe_van_share_code';
  var LS_TOKEN = 'ik_wordt_er_moe_van_share_token';
  var syncing = false;
  var pendingSyncPayload = null;

  function lsGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  // v7.21: deelcode blijft op dit apparaat. Naast localStorage ook in
  // IndexedDB (aparte opslag) + spiegel-sleutels, en persistente opslag
  // aanvragen zodat de browser de gegevens niet opruimt bij ruimtegebrek.
  var LS_SAVED = 'shopping_list_saved_code';
  var LS_DEVICE = 'shopping_list_device_code';
  function idbOpen(cb) {
    try {
      var req = indexedDB.open('shopping-list-device', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('kv'); };
      req.onsuccess = function () { cb(req.result); };
      req.onerror = function () { cb(null); };
    } catch (e) { cb(null); }
  }
  function idbPut(val) {
    idbOpen(function (db) {
      if (!db) return;
      try {
        var tx = db.transaction('kv', 'readwrite');
        if (val) tx.objectStore('kv').put(val, 'share');
        else tx.objectStore('kv').delete('share');
        tx.oncomplete = function () { db.close(); };
      } catch (e) { try { db.close(); } catch (e2) {} }
    });
  }
  function mirrorCode() {
    var code = lsGet(LS_CODE), token = lsGet(LS_TOKEN);
    try {
      if (code) {
        var pretty = code.length === 8 ? code.slice(0, 4) + '-' + code.slice(4) : code;
        localStorage.setItem(LS_SAVED, pretty);
        localStorage.setItem(LS_DEVICE, code);
        idbPut({ code: code, token: token || '', ts: Date.now() });
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
      }
      /* v8.32: spiegels NOOIT wissen als de hoofdsleutel
         even leeg is (Robert: deelcode iedere keer eruit).
         Alleen "Stop delen" wist echt, via clearMirrors. */
    } catch (e) {}
  }
  function clearMirrors() {
    try {
      localStorage.removeItem(LS_SAVED);
      localStorage.removeItem(LS_DEVICE);
      localStorage.removeItem('shopping_list_pending_code');
    } catch (e) {}
    idbPut(null);
  }
  function lsSet(k, v) {
    try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) {}
    if (k === LS_CODE || k === LS_TOKEN) mirrorCode();
  }
  // Herstel bij openen: code weg uit de hoofdsleutel maar nog wel in een
  // spiegel of in IndexedDB -> terugzetten, zodat de lijst vanzelf terugkomt.
  (function restoreCode() {
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); } catch (e) {}
    if (lsGet(LS_CODE)) { mirrorCode(); return; }
    var cand = [lsGet(LS_DEVICE), lsGet(LS_SAVED), lsGet('shopping_list_pending_code')];
    for (var i = 0; i < cand.length; i++) {
      var c = String(cand[i] || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (isShortCode(c)) { try { localStorage.setItem(LS_CODE, c); } catch (e) {} mirrorCode(); return; }
    }
    idbOpen(function (db) {
      if (!db) return;
      try {
        var rq = db.transaction('kv', 'readonly').objectStore('kv').get('share');
        rq.onsuccess = function () {
          var v = rq.result; db.close();
          if (v && v.code && !lsGet(LS_CODE)) {
            try {
              localStorage.setItem(LS_CODE, v.code);
              if (v.token) localStorage.setItem(LS_TOKEN, v.token);
            } catch (e) {}
            mirrorCode();
            fire(v.code, null, null);
          }
        };
        rq.onerror = function () { db.close(); };
      } catch (e) { try { db.close(); } catch (e2) {} }
    });
  })();

  function isShortCode(code) {
    if (!code || code.length !== 8) return false;
    for (var i = 0; i < 8; i++) if (CODE_ALPHABET.indexOf(code[i]) < 0) return false;
    return true;
  }
  function normalizeCodeInput(raw) {
    var code = String(raw || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    return isShortCode(code) ? code : code.toLowerCase();
  }
  function generateShortCode() {
    var bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    var out = '';
    for (var i = 0; i < 8; i++) out += CODE_ALPHABET[bytes[i] % 32];
    return out;
  }
  function b64encode(buf) {
    var bytes = new Uint8Array(buf), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function b64decode(str) {
    var bin = atob(str), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function utf8(s) { return new TextEncoder().encode(s); }

  function pbkdf2Key(code, saltBytes) {
    return crypto.subtle.importKey('raw', utf8(code), 'PBKDF2', false, ['deriveKey'])
      .then(function (base) {
        return crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt: saltBytes, iterations: KDF_ITERATIONS, hash: 'SHA-256' },
          base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      });
  }
  function lookupHash(code, salt) {
    return crypto.subtle.importKey('raw', utf8(code), 'PBKDF2', false, ['deriveBits'])
      .then(function (base) {
        return crypto.subtle.deriveBits(
          { name: 'PBKDF2', salt: utf8(salt || 'ik-wordt-er-moe-van-lookup'), iterations: KDF_ITERATIONS, hash: 'SHA-256' },
          base, 256);
      })
      .then(function (bits) {
        return Array.prototype.map.call(new Uint8Array(bits), function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('');
      });
  }
  function encryptEntry(code, token) {
    var salt = new Uint8Array(16), iv = new Uint8Array(12);
    crypto.getRandomValues(salt); crypto.getRandomValues(iv);
    return pbkdf2Key(code, salt).then(function (key) {
      return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, utf8(token));
    }).then(function (ct) {
      var all = new Uint8Array(12 + ct.byteLength);
      all.set(iv, 0); all.set(new Uint8Array(ct), 12);
      return { salt: b64encode(salt), data: b64encode(all) };
    });
  }
  function decryptEntry(code, saltB64, dataB64) {
    var salt = b64decode(saltB64), all = b64decode(dataB64);
    return pbkdf2Key(code, salt).then(function (key) {
      return crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: all.slice(0, 12) }, key, all.slice(12));
    }).then(function (pt) { return new TextDecoder().decode(pt); });
  }
  function payloadKey(token) {
    return crypto.subtle.digest('SHA-256', utf8('ik-wordt-er-moe-van:' + token))
      .then(function (h) {
        return crypto.subtle.importKey('raw', h, 'AES-GCM', false, ['encrypt', 'decrypt']);
      });
  }
  function encryptPayload(token, plain) {
    var iv = new Uint8Array(12); crypto.getRandomValues(iv);
    return payloadKey(token).then(function (key) {
      return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, utf8(plain));
    }).then(function (ct) {
      var all = new Uint8Array(12 + ct.byteLength);
      all.set(iv, 0); all.set(new Uint8Array(ct), 12);
      return JSON.stringify({ v: 1, data: b64encode(all) });
    });
  }
  function decryptPayload(token, body) {
    var o;
    try { o = JSON.parse(body); } catch (e) { return Promise.resolve(null); }
    if (!o || !o.data) return Promise.resolve(null);
    var all = b64decode(o.data);
    return payloadKey(token).then(function (key) {
      return crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, key, all.slice(12));
    }).then(function (pt) { return new TextDecoder().decode(pt); });
  }

  function http(method, url, body) {
    if (method === 'GET')
      url += (url.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now() + '-' + Math.floor(Math.random() * 1e9);
    return fetch(url, {
      method: method,
      cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json', 'Accept': 'application/json' }
                    : { 'Accept': 'application/json' },
      body: body || undefined
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    });
  }
  function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }

  function directoryEntries() {
    return http('GET', 'https://api.npoint.io/' + DIRECTORY_TOKEN).then(function (body) {
      var entries = JSON.parse(body).entries;
      if (!entries) throw new Error('register onleesbaar');
      return entries;
    });
  }
  function resolveShortCode(code) {
    return lookupHash(code).then(function (hash) {
      function attempt(n) {
        return directoryEntries().then(function (entries) {
          var entry = entries[hash];
          if (entry) {
            return decryptEntry(code, entry.salt, entry.data).then(function (token) {
              if (!token) throw new Error('code niet gevonden');
              return token;
            });
          }
          if (n < 3) return sleep(800 + n * 900).then(function () { return attempt(n + 1); });
          throw new Error('code niet gevonden');
        });
      }
      return attempt(0);
    });
  }
  function registerShortCode(code, token, attempt) {
    attempt = attempt || 0;
    return lookupHash(code).then(function (hash) {
      return directoryEntries().then(function (entries) {
        var existing = entries[hash];
        function proceed() {
          return encryptEntry(code, token).then(function (enc) {
            entries[hash] = { v: 2, salt: enc.salt, data: enc.data, ts: Date.now() };
            return http('POST', 'https://api.npoint.io/' + DIRECTORY_TOKEN,
              JSON.stringify({ v: 2, entries: entries }))
              .catch(function () {})
              .then(function () {
                function verify(tries) {
                  return directoryEntries().then(function (nowEntries) {
                    var now = nowEntries[hash];
                    if (now && now.data === enc.data) return code;
                    if (now) throw new Error('conflict');
                    throw new Error('nog niet zichtbaar');
                  }).catch(function (e) {
                    if (tries < 3) return sleep(1000 + tries * 1200).then(function () { return verify(tries + 1); });
                    if (attempt < 2) return registerShortCode(code, token, attempt + 1);
                    throw new Error('registratie mislukt');
                  });
                }
                return verify(0);
              });
          });
        }
        if (existing) {
          return decryptEntry(code, existing.salt, existing.data)
            .then(function (found) {
              if (found === token) return code;
              throw new Error('code bestaat al');
            }, function () { throw new Error('code bestaat al'); });
        }
        return proceed();
      });
    });
  }

  // Last-write-wins per winkel en per artikel (updatedAt),
  // verwijderingen via deleted-vlag blijven bewaard — als Android.
  function mergePayloads(localJson, remoteJson) {
    try {
      var local = JSON.parse(localJson);
      if (!remoteJson || !String(remoteJson).trim()) return localJson;
      var remote = JSON.parse(remoteJson);
      var storesById = {}, outStores = [];
      (local.stores || []).forEach(function (s) { storesById[s.id] = s; outStores.push(s); });
      (remote.stores || []).forEach(function (rs) {
        var ls = storesById[rs.id];
        if (!ls) { storesById[rs.id] = rs; outStores.push(rs); return; }
        if ((rs.updatedAt || 0) > (ls.updatedAt || 0)) {
          ls.name = rs.name; if (rs.origName) ls.origName = rs.origName; else delete ls.origName; ls.deleted = !!rs.deleted; ls.updatedAt = rs.updatedAt; if (typeof rs.pos === 'number') ls.pos = rs.pos;
        }
        var itemsById = {}, outItems = [];
        (ls.items || []).forEach(function (it) { itemsById[it.id] = it; outItems.push(it); });
        (rs.items || []).forEach(function (ri) {
          var li = itemsById[ri.id];
          if (!li) { itemsById[ri.id] = ri; outItems.push(ri); }
          else if ((ri.updatedAt || 0) > (li.updatedAt || 0)) {
            li.name = ri.name; li.qty = ri.qty; li.done = !!ri.done;
            li.detail = ri.detail || ''; if (typeof ri.group === 'number' || (typeof ri.group === 'string' && ri.group.indexOf('custom:') === 0)) li.group = ri.group; else delete li.group;
            li.deleted = !!ri.deleted; li.updatedAt = ri.updatedAt;
          }
        });
        ls.items = outItems;
      });
      // v8.00: hernoemde winkel (origName) en aparte winkel met de
      // oude naam zijn dezelfde winkel: samenvoegen in de hernoemde,
      // artikelen behouden, dubbele tombstone met nieuwere updatedAt
      // zodat een oude payload hem niet terugbrengt.
      var _nkS = function (n) { return String(n || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, ''); };
      outStores.filter(function (r) { return !r.deleted && r.origName && _nkS(r.origName) !== _nkS(r.name); }).forEach(function (r) {
        outStores.filter(function (o) { return o.id !== r.id && _nkS(o.name) === _nkS(r.origName); }).forEach(function (o) {
          var open = (o.items || []).some(function (i) { return !i.deleted; });
          if (o.deleted && !open) return;
          var nowS = Date.now();
          (o.items || []).forEach(function (it) {
            if (it.deleted) return;
            var dup = (r.items || []).find(function (x) { return !x.deleted && _nkS(x.name) === _nkS(it.name); });
            var sameId = (r.items || []).find(function (x) { return x.id === it.id; });
            if (!dup && !sameId) { r.items = r.items || []; r.items.push(Object.assign({}, it, { deleted: false, updatedAt: Math.max(nowS, (it.updatedAt || 0) + 1) })); }
            it.deleted = true; it.updatedAt = nowS;
          });
          o.deleted = true; o.updatedAt = Math.max(nowS, (o.updatedAt || 0) + 1);
          r.updatedAt = Math.max(nowS, (r.updatedAt || 0) + 1);
        });
      });
      outStores.sort(function (a, b) { return (a.pos || 0) - (b.pos || 0); });
      local.stores = outStores;
      var seen = {}, products = [];
      (local.customProducts || []).concat(remote.customProducts || []).forEach(function (p) {
        if (p && !seen[p]) { seen[p] = true; products.push(p); }
      });
      local.customProducts = products;
      // v7.48: schone basislijst. catalogVersion nieuwste wint;
      // zodra een kant gemigreerd is, brengt een oude payload
      // folder-onzin (bv. LIVARNO ...) niet terug. Eigen producten
      // met groepskeuze of hernoeming blijven altijd staan.
      var catVer = Math.max(local.catalogVersion || 0, remote.catalogVersion || 0);
      local.catalogVersion = catVer;
      if (catVer >= 2) {
        var nk = function (n) { return String(n || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); };
        var prot = {};
        [local.groupOverrides || {}, remote.groupOverrides || {}].forEach(function (src) {
          Object.keys(src).forEach(function (k) { prot[k] = true; });
        });
        [local.catalogOverrides || {}, remote.catalogOverrides || {}].forEach(function (src) {
          Object.keys(src).forEach(function (k) {
            var o = src[k];
            if (o && o.hidden && o.renamedTo) prot[nk(o.renamedTo)] = true;
          });
        });
        local.customProducts = (local.customProducts || []).filter(function (p) {
          var c = String(p || '').trim();
          if (!c) return false;
          if (prot[nk(c)]) return true;
          var first = c.split(/\s+/)[0];
          if (/^[A-Z][A-Z0-9&.'-]{2,}$/.test(first) && /[A-Z]{3,}/.test(first)) return false;
          if (/^(livarno|parkside|crivit|esmara|silvercrest|a-merk|huismerk)\b/i.test(c)) return false;
          return true;
        });
      }
      // Top-1000 verwijderingen/terugzettingen: per artikel laatste wint.
      var cat = {};
      [local.catalogOverrides || {}, remote.catalogOverrides || {}].forEach(function (src) {
        Object.keys(src).forEach(function (k) {
          var v = src[k];
          if (v && (!cat[k] || (v.updatedAt || 0) >= (cat[k].updatedAt || 0))) cat[k] = v;
        });
      });
      local.catalogOverrides = cat;
      // v7.29: eigen groepen + groepskeuzes samenvoegen (unie).
      // Eigen groep: nieuwste naam per id wint. Groepskeuze per
      // product: lokale (net gemaakte) keuze wint van oude remote.
      var groupsById = {}, outGroups = [];
      (remote.customGroups || []).concat(local.customGroups || []).forEach(function (g) {
        if (!g || !g.id || !g.name) return;
        var prev = groupsById[g.id];
        if (!prev) { groupsById[g.id] = g; outGroups.push(g); }
        else if ((g.updatedAt || 0) >= (prev.updatedAt || 0)) { prev.name = g.name; prev.deleted = !!g.deleted; prev.updatedAt = g.updatedAt; }
      });
      local.customGroups = outGroups;
      var go = {};
      [remote.groupOverrides || {}, local.groupOverrides || {}].forEach(function (src) {
        Object.keys(src).forEach(function (k) { go[k] = src[k]; });
      });
      Object.keys(go).forEach(function (k) {
        var v = go[k];
        if (typeof v === 'string' && v.indexOf('custom:') === 0) {
          var grp = groupsById[v.slice(7)];
          if (!grp || grp.deleted) go[k] = 7;
        }
      });
      local.groupOverrides = go;
      // v7.40: afgehandelde suggesties (suggestionSeen): unie van beide
      // kanten, nieuwste tijdstempel per product wint. Oude payload
      // zonder dit veld wist niets.
      var seenSug = {};
      [local.suggestionSeen || {}, remote.suggestionSeen || {}].forEach(function (src) {
        if (!src || typeof src !== 'object' || Array.isArray(src)) return;
        Object.keys(src).forEach(function (k) {
          var v = src[k];
          var ts = typeof v === 'number' ? v : ((v && v.updatedAt) || 0);
          if (!seenSug[k] || ts >= seenSug[k]) seenSug[k] = ts || seenSug[k] || 1;
        });
      });
      local.suggestionSeen = seenSug;
      // v7.34: winkelvolgorde van de groepen: nieuwste wint.
      // Oude payload zonder volgorde wist de lokale volgorde niet.
      var localOrderAt = local.groupOrderUpdatedAt || 0;
      var remoteOrderAt = remote.groupOrderUpdatedAt || 0;
      if (Array.isArray(remote.groupOrder) && remoteOrderAt > localOrderAt) {
        local.groupOrder = remote.groupOrder;
        local.groupOrderUpdatedAt = remoteOrderAt;
      } else if (!Array.isArray(local.groupOrder)) {
        local.groupOrder = Array.isArray(remote.groupOrder) ? remote.groupOrder : [];
        local.groupOrderUpdatedAt = Array.isArray(remote.groupOrder) ? remoteOrderAt : localOrderAt;
      }
      // v7.45: hernoemde producten (catalogOverrides hidden +
      // renamedTo): oude naam nergens terugbrengen, groepskeuze en
      // suggestionSeen verhuizen mee, lijstitems mee hernoemen en
      // open dubbelen in dezelfde winkel samenvoegen.
      function normKey(n) {
        return String(n || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      }
      Object.keys(local.catalogOverrides || {}).forEach(function (k) {
        var o = local.catalogOverrides[k];
        if (!o || !o.hidden || !o.renamedTo || !o.name) return;
        var oldKey = normKey(o.name), newKey = normKey(o.renamedTo);
        if (!oldKey || !newKey || oldKey === newKey) return;
        if (local.groupOverrides[oldKey] !== undefined && local.groupOverrides[newKey] === undefined) {
          local.groupOverrides[newKey] = local.groupOverrides[oldKey];
        }
        delete local.groupOverrides[oldKey];
        if (local.suggestionSeen[oldKey]) {
          local.suggestionSeen[newKey] = Math.max(local.suggestionSeen[newKey] || 0, local.suggestionSeen[oldKey]);
          delete local.suggestionSeen[oldKey];
        }
        local.customProducts = (local.customProducts || []).filter(function (p) {
          return normKey(p) !== oldKey && normKey(p) !== newKey;
        });
        local.customProducts.unshift(o.renamedTo);
        (local.stores || []).forEach(function (st) {
          (st.items || []).forEach(function (it) {
            if (!it || it.deleted || normKey(it.name) !== oldKey) return;
            var dup = (st.items || []).find(function (x) {
              return x.id !== it.id && !x.deleted && normKey(x.name) === newKey;
            }) || null;
            it.name = o.renamedTo;
            it.updatedAt = Math.max(it.updatedAt || 0, o.updatedAt || 0);
            if (local.groupOverrides[newKey] !== undefined) it.group = local.groupOverrides[newKey];
            if (dup) {
              if (it.detail && !dup.detail) dup.detail = it.detail;
              if (it.qty && !dup.qty) dup.qty = it.qty;
              dup.updatedAt = Math.max(dup.updatedAt || 0, it.updatedAt || 0);
              it.deleted = true;
            }
          });
        });
      });
      (local.stores || []).forEach(function (st) {
        (st.items || []).forEach(function (it) {
          if (typeof it.group === 'string' && it.group.indexOf('custom:') === 0) {
            var grp2 = groupsById[it.group.slice(7)];
            if (!grp2 || grp2.deleted) it.group = 7;
          }
        });
      });
      return JSON.stringify(local);
    } catch (e) { return localJson; }
  }

  function fire(code, payload, message, stil) {
    var ev = {};
    if (code !== null && code !== undefined) ev.code = code;
    if (payload) ev.payload = payload;
    if (message) ev.message = message;
    if (stil) ev.stil = true;
    if (window.__syncEvent) window.__syncEvent(ev);
  }
  function fetchRemote(token) {
    return http('GET', 'https://api.npoint.io/' + token).then(function (body) {
      if (!body || body.trim() === 'null' || !body.trim()) return null;
      return decryptPayload(token, body);
    });
  }
  function pushMerged(token, merged) {
    return encryptPayload(token, merged).then(function (enc) {
      return http('POST', 'https://api.npoint.io/' + token, enc);
    });
  }

  function createShared(payload) {
    if (syncing) return; syncing = true;
    http('POST', 'https://www.npoint.io/documents', '{}')
      .then(function (resp) {
        var token = JSON.parse(resp).token;
        if (!token) throw new Error('geen token');
        function tryCode(tries) {
          if (tries >= 5) return Promise.resolve(token);
          var candidate = generateShortCode();
          return registerShortCode(candidate, token, 0).catch(function (e) {
            if (e.message === 'code bestaat al') return tryCode(tries + 1);
            throw e;
          });
        }
        return tryCode(0).then(function (code) {
          lsSet(LS_CODE, code); lsSet(LS_TOKEN, token);
          return pushMerged(token, payload).then(function () {
            fire(code, null, 'Gedeelde lijst gemaakt. Geef de deelcode aan je partner.');
          });
        });
      })
      .catch(function () { fire(null, null, 'Gedeelde lijst maken lukte niet — is er internet?'); })
      .then(function () { syncing = false; });
  }
  function joinShared(rawCode, payload) {
    if (syncing) return; syncing = true;
    var code = normalizeCodeInput(rawCode);
    var tokenPromise;
    if (!isShortCode(code) && code.length < 12) {
      syncing = false;
      fire(null, null, 'Deze code is niet gevonden. Controleer de deelcode.');
      return;
    }
    /* v8.32: deelcode meteen als pending bewaren, zodat
       sluiten tijdens verbinden hem niet kwijtraakt;
       bij heropenen verbindt hij vanzelf opnieuw. */
    if (isShortCode(code)) {
      try { localStorage.setItem('shopping_list_pending_code', code); }
      catch (e) {}
    }
    tokenPromise = isShortCode(code) ? resolveShortCode(code) : Promise.resolve(code);
    tokenPromise.then(function (token) {
      /* Code bestaat echt: nu al bewaren (hoofd + spiegels),
         niet pas na ophalen/versturen van de lijst. */
      lsSet(LS_CODE, code); lsSet(LS_TOKEN, token);
      return fetchRemote(token).then(function (remote) {
        var merged = mergePayloads(payload, remote);
        return pushMerged(token, merged).then(function () {
          fire(code, merged, 'Verbonden. Lijsten zijn samengevoegd.');
        });
      });
    }).catch(function (e) {
      if (e && e.message === 'code niet gevonden') {
        try { localStorage.removeItem('shopping_list_pending_code'); }
        catch (e2) {}
      }
      fire(null, null, e && e.message === 'code niet gevonden'
        ? 'Deze code is niet gevonden. Controleer de deelcode.'
        : 'Verbinden lukte niet — is er internet?');
    }).then(function () { syncing = false; });
  }
  // v8.30: stil = periodieke/terugkom-sync zonder melding, ook niet
  // bij een fout. Wacht er al een sync in de rij, dan wint de
  // melding: stil+handmatig in de rij blijft handmatig (met melding),
  // zodat een handmatige sync zijn melding nooit verliest en een
  // stille sync nooit alsnog een melding geeft.
  function syncShared(payload, stil) {
    if (syncing) {
      pendingSyncPayload = {
        payload: payload,
        stil: pendingSyncPayload ? (pendingSyncPayload.stil && !!stil) : !!stil
      };
      return;
    }
    var code = lsGet(LS_CODE);
    if (!code) return;
    syncing = true;
    var token = lsGet(LS_TOKEN);
    var tokenPromise = token ? Promise.resolve(token)
      : (isShortCode(code) ? resolveShortCode(code) : Promise.resolve(code));
    tokenPromise.then(function (tok) {
      lsSet(LS_TOKEN, tok);
      return fetchRemote(tok).then(function (remote) {
        var merged = mergePayloads(payload, remote);
        return pushMerged(tok, merged).then(function () {
          fire(code, merged, stil ? null : 'Gesynchroniseerd.', stil);
        });
      });
    }).catch(function () {
      if (!stil) fire(null, null, 'Synchroniseren lukte niet — later opnieuw.');
    }).then(function () {
      syncing = false;
      if (pendingSyncPayload) { var p = pendingSyncPayload; pendingSyncPayload = null; syncShared(p.payload, p.stil); }
    });
  }

  /* Gemini-sleutel versleuteld synchroniseren met de deelcode.
     Aparte registervermelding onder een eigen PBKDF2-hash; de
     vermelding zelf is AES-256-GCM met sleutel PBKDF2(deelcode,
     willekeurige salt, 600000). Plaintext alleen in geheugen:
     {"v":1,"geminiKey":"...","updatedAt":...}. Nooit in de
     boodschappenpayload, nooit onversleuteld naar de server. */
  var SLEUTEL_LOOKUP_SALT = 'zwevende-muis-sleutel-lookup-v1';
  function sleutelHash(code) { return lookupHash(code, SLEUTEL_LOOKUP_SALT); }
  function encryptSleutel(code, geminiKey, updatedAt) {
    return encryptEntry(code, JSON.stringify(
      { v: 1, geminiKey: geminiKey, updatedAt: updatedAt }));
  }
  function decryptSleutel(code, entry) {
    return decryptEntry(code, entry.salt, entry.data).then(function (plain) {
      var o = JSON.parse(plain);
      if (!o || !o.geminiKey) throw new Error('sleutel onleesbaar');
      return { key: String(o.geminiKey), ts: Number(o.updatedAt) || 0 };
    });
  }
  function schrijfSleutelEntry(hash, entry, poging) {
    poging = poging || 0;
    return directoryEntries().then(function (entries) {
      entries[hash] = entry;
      return http('POST', 'https://api.npoint.io/' + DIRECTORY_TOKEN,
        JSON.stringify({ v: 2, entries: entries }));
    }).then(function () {
      return directoryEntries().then(function (entries) {
        var nu = entries[hash];
        if (nu && nu.data === entry.data) return true;
        if (poging < 3) return sleep(700 + poging * 700)
          .then(function () { return schrijfSleutelEntry(hash, entry, poging + 1); });
        throw new Error('sleutel-sync niet bevestigd');
      });
    });
  }
  /* Geeft {actie:'gepusht'|'opgehaald'|'gelijk'|'geen', key, ts}.
     Nieuwste updatedAt wint; lokaal zonder tijdstempel (oude
     versie) wordt als nu behandeld alleen als er nog niets
     gesynchroniseerd is. */
  function syncSleutel(rawCode, lokaleKey, lokaleTs) {
    var code = normalizeCodeInput(rawCode);
    if (!isShortCode(code)) return Promise.reject(new Error('geen geldige deelcode'));
    lokaleKey = String(lokaleKey || '').trim();
    lokaleTs = Number(lokaleTs) || 0;
    return sleutelHash(code).then(function (hash) {
      return directoryEntries().then(function (entries) {
        var entry = entries[hash];
        var remoteP = entry ? decryptSleutel(code, entry)
          : Promise.resolve(null);
        return remoteP.then(function (remote) {
          if (lokaleKey && (!remote || lokaleTs > remote.ts)) {
            var ts = lokaleTs || Date.now();
            return encryptSleutel(code, lokaleKey, ts).then(function (enc) {
              return schrijfSleutelEntry(hash,
                { v: 3, kind: 'muis-sleutel', salt: enc.salt,
                  data: enc.data, ts: Date.now() });
            }).then(function () {
              return { actie: 'gepusht', key: lokaleKey, ts: ts };
            });
          }
          if (remote && (!lokaleKey || remote.ts > lokaleTs))
            return { actie: 'opgehaald', key: remote.key, ts: remote.ts };
          if (remote || lokaleKey)
            return { actie: 'gelijk', key: lokaleKey || remote.key,
                     ts: Math.max(lokaleTs, remote ? remote.ts : 0) };
          return { actie: 'geen', key: '', ts: 0 };
        });
      });
    });
  }
  window.MuisSleutelSync = { sync: syncSleutel };


  // Zelfde interface als de Android-bridge, zodat index.html ongewijzigd werkt.
  window.AndroidSync = {
    getCode: function () { return lsGet(LS_CODE); },
    create: createShared,
    join: joinShared,
    syncNow: syncShared,
    syncNowSilent: function (payload) { syncShared(payload, true); },
    shareCode: function () {
      var code = lsGet(LS_CODE);
      if (!code) return;
      var pretty = code.length === 8 ? code.slice(0, 4) + '-' + code.slice(4) : code;
      if (navigator.share) { navigator.share({ text: pretty }).catch(function () {}); }
      else if (navigator.clipboard) {
        navigator.clipboard.writeText(pretty).then(function () {
          fire(null, null, 'Deelcode gekopieerd: ' + pretty);
        });
      }
    },
    stop: function () {
      lsSet(LS_CODE, ''); lsSet(LS_TOKEN, ''); clearMirrors();
    }
  };

  // Scannen op iPhone: BarcodeDetector waar beschikbaar, anders handmatig.
  window.AndroidScan = {
    start: function () {
      if (!('BarcodeDetector' in window) || !navigator.mediaDevices) {
        if (window.__scanEvent) window.__scanEvent({ code: '', name: '' });
        return;
      }
      if (document.getElementById('scanOverlay')) return;
      var overlay = document.createElement('div');
      overlay.id = 'scanOverlay';
      overlay.style.cssText = 'position:fixed;inset:0;background:#000;z-index:200;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px';
      var video = document.createElement('video');
      video.setAttribute('playsinline', ''); video.muted = true;
      video.style.cssText = 'width:100%;max-height:78vh;object-fit:cover';
      var close = document.createElement('button');
      close.textContent = 'Sluiten';
      close.style.cssText = 'padding:12px 26px;border-radius:14px;border:1px solid rgba(255,255,255,.3);background:rgba(255,255,255,.12);color:#fff;font-weight:700';
      overlay.appendChild(video); overlay.appendChild(close);
      document.body.appendChild(overlay);
      // v7.88: scanner als laag in de centrale terug-navigatie
      try { if (window.__slNav) window.__slNav.sync(); } catch (e) {}
      var stream = null, stopped = false;
      function done(result) {
        if (stopped) return; stopped = true;
        if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
        window.__slCloseScan = null;
        overlay.remove();
        if (result && window.__scanEvent) window.__scanEvent(result);
      }
      close.addEventListener('click', function () { done(null); });
      // Toestel-terug sluit alleen de scanner (camera uit, geen resultaat)
      window.__slCloseScan = function () { done(null); return true; };
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        .then(function (s) {
          stream = s; video.srcObject = s; return video.play();
        })
        .then(function () {
          var detector = new BarcodeDetector();
          (function scan() {
            if (stopped) return;
            detector.detect(video).then(function (codes) {
              if (codes && codes.length) {
                var code = codes[0].rawValue || '';
                var clean = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
                if (/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(clean)) { done({ code: code, name: '' }); return; }
                fetch('https://world.openfoodfacts.org/api/v2/product/' +
                      encodeURIComponent(code) + '.json?fields=product_name,product_name_nl,brands')
                  .then(function (r) { return r.json(); })
                  .then(function (d) {
                    var p = d && d.product;
                    var name = p ? (p.product_name_nl || p.product_name || '') : '';
                    done({ code: code, name: name });
                  })
                  .catch(function () { done({ code: code, name: '' }); });
                return;
              }
              requestAnimationFrame(scan);
            }).catch(function () { requestAnimationFrame(scan); });
          })();
        })
        .catch(function () { done({ code: '', name: '' }); });
    }
  };

  // Alleen voor lokale tests (Node): protocol-functies exporteren.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      isShortCode: isShortCode, normalizeCodeInput: normalizeCodeInput,
      lookupHash: lookupHash, encryptEntry: encryptEntry, decryptEntry: decryptEntry,
      encryptPayload: encryptPayload, decryptPayload: decryptPayload,
      mergePayloads: mergePayloads, DIRECTORY_TOKEN: DIRECTORY_TOKEN
    };
  }
})();
