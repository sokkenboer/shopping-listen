'use strict';
/* Zwevende Muis webversie v1.8 — Gemini Live praat, Shopping List schrijft echt.
   Sleutel + deelcode op dit toestel (localStorage); sleutel synct versleuteld
   met de deelcode, nooit in de code of onversleuteld naar de server.
   Microfoon uit in rust: stream bestaat alleen tijdens een gesprek. */
var VERSIE = 'v1.8 web';
var INSTRUCTIE = 'Je bent Muis, een vrolijke, warme, spontane assistente. Spreek alleen Nederlands. ' +
  'Antwoord kort: 1 tot 2 zinnen. Verzin niets. Versta je het niet, zeg dan alleen: Wat zei je? ' +
  'Zeg zijn naam bijna nooit, alleen in de begroeting. ' +
  'Boodschappenlijst: zegt Robert "zet <product> bij (de) <winkel>" (ook met op de lijst), roep dan ' +
  'ALTIJD meteen de functie zet_op_lijst aan met dat product en die winkel. Zeg vooraf niets en beweer ' +
  'nooit dat iets op de lijst staat voordat het functieresultaat terug is. Bevestig daarna alleen kort ' +
  'met het resultaat, bijvoorbeeld: ✓ Pindakaas → Aldi Nederland. Mislukt het of is er geen deelcode ' +
  'bewaard, zeg dat eerlijk en dat de deelcode één keer in de app geplakt moet worden. ' +
  'Verwijderen of afvinken kun je niet; zeg dat eerlijk als Robert dat vraagt.';
var MODELLEN = ['models/gemini-4-live', 'models/gemini-3.8-live'];

/* ---------- pure logica (ook in Node getest) ---------- */
function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
function parseZet(tekst) {
  var t = ' ' + norm(tekst) + ' ';
  var m = t.match(/\b(?:zet|set)\s+(.+?)\s+(?:op de lijst\s+)?bij\s+(?:de\s+|het\s+)?([a-z0-9 ]+?)(?:\s+op de lijst)?\s*$/);
  if (!m) return null;
  var product = m[1].replace(/\s+op de lijst$/, '').trim();
  var winkel = m[2].replace(/\s+op de lijst$/, '').trim();
  if (!product || !winkel || product === 'op de lijst') return null;
  return { product: product, winkel: winkel };
}
function canonWinkel(naam) {
  var n = norm(naam);
  if (n === 'aldi' || n === 'aldi nederland') return 'Aldi Nederland';
  return String(naam || '').trim().replace(/\b\w/g, function (c) { return c.toUpperCase(); });
}
function cap(s) { s = String(s || '').trim(); return s ? s[0].toUpperCase() + s.slice(1) : s; }
function slug(s) { return norm(s).replace(/ /g, '-') || 'winkel'; }
/* Voeg toe aan payload-object; geeft {payload, product, winkel} terug. */
function addToPayload(payload, product, winkel, nu) {
  nu = nu || Date.now();
  var data;
  try { data = JSON.parse(payload || '{}'); } catch (e) { data = {}; }
  if (!Array.isArray(data.stores)) data.stores = [];
  var winkelNaam = canonWinkel(winkel);
  var store = null;
  data.stores.forEach(function (s) { if (!store && !s.deleted && norm(s.name) === norm(winkelNaam)) store = s; });
  if (!store) {
    var id = slug(winkelNaam), basis = id, i = 2;
    while (data.stores.some(function (s) { return s.id === id; })) id = basis + '-' + (i++);
    var maxPos = data.stores.reduce(function (a, s) { return Math.max(a, s.pos || 0); }, -1);
    store = { id: id, name: winkelNaam, deleted: false, updatedAt: nu, pos: maxPos + 1, items: [] };
    data.stores.push(store);
  }
  if (!Array.isArray(store.items)) store.items = [];
  var productNaam = cap(product), item = null;
  store.items.forEach(function (it) { if (!item && norm(it.name) === norm(productNaam)) item = it; });
  if (item) { item.done = false; item.deleted = false; item.updatedAt = nu; }
  else store.items.push({ id: 'zm' + nu.toString(36) + Math.random().toString(36).slice(2, 7),
    name: productNaam, qty: '', done: false, detail: '', deleted: false, updatedAt: nu });
  return { payload: JSON.stringify(data), product: productNaam, winkel: store.name };
}
function payloadHeeft(payload, product, winkel) {
  try {
    var data = JSON.parse(payload || '{}');
    return (data.stores || []).some(function (s) {
      return !s.deleted && norm(s.name) === norm(canonWinkel(winkel)) &&
        (s.items || []).some(function (it) { return !it.deleted && !it.done && norm(it.name) === norm(product); });
    });
  } catch (e) { return false; }
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseZet: parseZet, canonWinkel: canonWinkel, addToPayload: addToPayload, payloadHeeft: payloadHeeft };
}

/* ---------- browser ---------- */
if (typeof document !== 'undefined') {
  var $ = function (id) { return document.getElementById(id); };
  var LS_KEY = 'zwevende_muis_web_gemini_key', LS_CODE = 'zwevende_muis_web_deelcode',
      LS_KEY_TS = 'zwevende_muis_web_gemini_key_ts';
  var ws = null, stream = null, actx = null, processor = null, source = null;
  var playCtx = null, playNext = 0, playingUntil = 0;
  var actief = false, setupKlaar = false, poging = 0, laatsteSpraak = 0, stilTimer = null;
  var inputTekst = '', toolSleutel = '', vangnetSleutel = '', greeted = false;

  function status(t) { $('status').textContent = t; }
  function bel(wie, tekst) {
    if (!tekst) return;
    var el = $(wie); el.textContent = tekst; el.parentElement.style.display = 'block';
  }
  function checklist() {
    $('checkSleutel').textContent = (localStorage.getItem(LS_KEY) ? '✓' : '○') + ' Gemini-sleutel';
    $('checkCode').textContent = (localStorage.getItem(LS_CODE) ? '✓' : '○') + ' Shopping List-deelcode';
    $('checkMic').textContent = (actief ? '🎤' : '○') + ' Microfoon ' + (actief ? 'aan (gesprek)' : 'uit in rust');
  }

  /* --- Shopping List schrijven via sync.js --- */
  var syncWacht = null;
  window.__syncEvent = function (ev) {
    if (syncWacht) { var w = syncWacht; syncWacht = null; w(ev); }
  };
  function syncStap(actie) {
    return new Promise(function (resolve, reject) {
      var klaar = false;
      syncWacht = function (ev) { if (!klaar) { klaar = true; resolve(ev); } };
      setTimeout(function () { if (!klaar) { klaar = true; syncWacht = null; reject(new Error('timeout')); } }, 30000);
      actie();
    });
  }
  function zetOpLijst(product, winkel) {
    var code = (localStorage.getItem(LS_CODE) || '').trim();
    if (!code) return Promise.resolve({ ok: false, tekst: 'Geen deelcode bewaard. Plak de deelcode één keer in de app; er is niets op de lijst gezet.' });
    return syncStap(function () { window.AndroidSync.join(code, '{"stores":[]}'); }).then(function (ev) {
      if (!ev.payload) throw new Error(ev.message || 'verbinden mislukt');
      var r = addToPayload(ev.payload, product, winkel);
      return syncStap(function () { window.AndroidSync.syncNow(r.payload); }).then(function (ev2) {
        if (ev2.payload && payloadHeeft(ev2.payload, r.product, r.winkel))
          return { ok: true, tekst: '✓ ' + r.product + ' → ' + r.winkel };
        /* gelijktijdige sync overschreef: één herkansing */
        var basis = ev2.payload || r.payload;
        var r2 = addToPayload(basis, product, winkel, Date.now() + 1);
        return syncStap(function () { window.AndroidSync.syncNow(r2.payload); }).then(function (ev3) {
          if (ev3.payload && payloadHeeft(ev3.payload, r2.product, r2.winkel))
            return { ok: true, tekst: '✓ ' + r2.product + ' → ' + r2.winkel };
          return { ok: false, tekst: 'Schrijven naar Shopping List is niet bevestigd; er staat mogelijk niets op de lijst.' };
        });
      });
    }).catch(function (e) {
      return { ok: false, tekst: 'Schrijven naar Shopping List mislukte (' + e.message + '); er is niets bevestigd op de lijst gezet.' };
    });
  }

  /* --- instellingen --- */
  function sleutelSync(code) {
    if (!code || !window.MuisSleutelSync) return Promise.resolve(null);
    return window.MuisSleutelSync.sync(code,
      localStorage.getItem(LS_KEY) || '',
      Number(localStorage.getItem(LS_KEY_TS)) || 0).then(function (r) {
      if (r.key) {
        localStorage.setItem(LS_KEY, r.key);
        if (r.ts) localStorage.setItem(LS_KEY_TS, String(r.ts));
      }
      checklist();
      return r;
    });
  }
  function bewaar() {
    var key = $('sleutel').value.trim(), code = $('deelcode').value.trim();
    if (key) {
      localStorage.setItem(LS_KEY, key);
      localStorage.setItem(LS_KEY_TS, String(Date.now()));
    }
    if (code) localStorage.setItem(LS_CODE, code);
    $('sleutel').value = ''; $('deelcode').value = '';
    checklist();
    var gebruikCode = code || (localStorage.getItem(LS_CODE) || '').trim();
    if (gebruikCode) {
      status('Deelcode controleren…');
      syncStap(function () { window.AndroidSync.join(gebruikCode, '{"stores":[]}'); }).then(function (ev) {
        if (!ev.payload) {
          status('Deelcode niet verbonden: ' + (ev.message || 'onbekend'));
          return null;
        }
        return sleutelSync(gebruikCode).then(function (r) {
          if (r && r.actie === 'opgehaald')
            status('Verbonden met je Shopping List ✓ Gemini-sleutel opgehaald ✓');
          else if (r && r.actie === 'gepusht')
            status('Verbonden met je Shopping List ✓ Gemini-sleutel versleuteld gesynchroniseerd ✓');
          else if (r && r.key)
            status('Verbonden met je Shopping List ✓ Gemini-sleutel staat klaar ✓');
          else
            status('Verbonden met je Shopping List ✓ Plak één keer je Gemini-sleutel; daarna synct hij versleuteld mee.');
        }).catch(function () {
          status('Verbonden met je Shopping List ✓ Sleutel synchroniseren lukte niet — internet?');
        });
      }).catch(function () { status('Deelcode controleren lukte niet — internet?'); });
    } else status('Bewaard op dit toestel ✓');
  }
  function wis() {
    localStorage.removeItem(LS_KEY); localStorage.removeItem(LS_CODE);
    localStorage.removeItem(LS_KEY_TS);
    if (window.AndroidSync) window.AndroidSync.stop();
    checklist(); status('Sleutel en deelcode gewist van dit toestel. Versleutelde kopie blijft bestaan; deelcode opnieuw invoeren haalt de sleutel terug.');
  }

  /* --- Gemini Live --- */
  function setupJson(model, niveau) {
    var setup = { model: model, generationConfig: { responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Aoede' } } } } };
    if (niveau === 2) setup.generationConfig.speechConfig.languageCode = 'nl-NL';
    if (niveau >= 1) {
      setup.systemInstruction = { parts: [{ text: INSTRUCTIE }] };
      setup.inputAudioTranscription = {}; setup.outputAudioTranscription = {};
      setup.tools = [{ functionDeclarations: [{ name: 'zet_op_lijst',
        description: 'Zet een product echt op Roberts Shopping List bij een winkel. Alleen als Robert zegt: zet <product> bij (de) <winkel>. Bevestig pas na het resultaat.',
        parameters: { type: 'OBJECT', properties: {
          product: { type: 'STRING', description: 'Het product, bijvoorbeeld pindakaas' },
          winkel: { type: 'STRING', description: 'De winkel, bijvoorbeeld Aldi of Lidl' } },
          required: ['product', 'winkel'] } }] }];
    }
    if (niveau === 2) setup.realtimeInputConfig = { automaticActivityDetection: {
      disabled: false, startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
      endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH', prefixPaddingMs: 250, silenceDurationMs: 550 } };
    return JSON.stringify({ setup: setup });
  }
  var LADDER = [];
  MODELLEN.forEach(function (m) { [2, 1, 0].forEach(function (n) { LADDER.push([m, n]); }); });

  function b64(bytes) {
    var bin = '', CH = 8192;
    for (var i = 0; i < bytes.length; i += CH)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(bin);
  }
  function speelPcm(b64data) {
    var bin = atob(b64data), n = bin.length >> 1;
    var buf = playCtx.createBuffer(1, n, 24000), ch = buf.getChannelData(0);
    for (var i = 0; i < n; i++) {
      var v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
      ch[i] = (v > 32767 ? v - 65536 : v) / 32768;
    }
    var src = playCtx.createBufferSource(); src.buffer = buf; src.connect(playCtx.destination);
    var start = Math.max(playCtx.currentTime + 0.03, playNext);
    src.start(start); playNext = start + buf.duration; playingUntil = playNext;
  }
  function stuurAudio(floats, rate) {
    if (!ws || ws.readyState !== 1 || !setupKlaar) return;
    if (playCtx && playCtx.currentTime < playingUntil + 0.5) return; /* echo-poort */
    var ratio = rate / 16000, outLen = Math.floor(floats.length / ratio);
    var pcm = new Uint8Array(outLen * 2), piek = 0;
    for (var i = 0; i < outLen; i++) {
      var v = floats[Math.floor(i * ratio)] || 0;
      piek = Math.max(piek, Math.abs(v));
      var s = Math.max(-1, Math.min(1, v * 1.6)) * 32767;
      pcm[i * 2] = s & 255; pcm[i * 2 + 1] = (s >> 8) & 255;
    }
    if (piek > 0.02) laatsteSpraak = Date.now();
    ws.send(JSON.stringify({ realtimeInput: { audio: { data: b64(pcm), mimeType: 'audio/pcm;rate=16000' } } }));
  }
  function clientTekst(tekst) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ clientContent: {
      turns: [{ role: 'user', parts: [{ text: tekst }] }], turnComplete: true } }));
  }
  function verwerkBericht(msg) {
    if (msg.setupComplete || msg.setup_complete) {
      setupKlaar = true; status('Praat maar! 🎤'); laatsteSpraak = Date.now();
      if (!greeted) { greeted = true; clientTekst('Begroet Robert exact met: Hallo Robert, wat kan ik voor je doen?'); }
      return;
    }
    if (msg.toolCall && msg.toolCall.functionCalls) {
      msg.toolCall.functionCalls.forEach(function (fc) {
        var args = fc.args || {};
        toolSleutel = norm(args.product) + '|' + norm(args.winkel);
        zetOpLijst(args.product || '', args.winkel || '').then(function (r) {
          bel('muisTekst', r.tekst);
          if (ws && ws.readyState === 1) ws.send(JSON.stringify({ toolResponse: { functionResponses: [
            { id: fc.id, name: fc.name, response: { output: r.tekst } }] } }));
        });
      });
      return;
    }
    var sc = msg.serverContent;
    if (!sc) return;
    if (sc.inputTranscription && sc.inputTranscription.text) {
      inputTekst += sc.inputTranscription.text; laatsteSpraak = Date.now();
      bel('jijTekst', inputTekst.trim());
      if (/\bstop\b/i.test(inputTekst)) { stopGesprek('Gestopt. Microfoon uit.'); return; }
    }
    if (sc.outputTranscription && sc.outputTranscription.text) bel('muisTekst', sc.outputTranscription.text.trim());
    var parts = (sc.modelTurn && sc.modelTurn.parts) || [];
    parts.forEach(function (p) {
      if (p.inlineData && p.inlineData.data) speelPcm(p.inlineData.data);
      if (p.text) bel('muisTekst', p.text.trim());
    });
    if (sc.turnComplete) {
      var gehoord = inputTekst; inputTekst = '';
      var z = parseZet(gehoord);
      if (z) {
        var sleutel = norm(z.product) + '|' + norm(z.winkel);
        if (sleutel !== toolSleutel && sleutel !== vangnetSleutel) {
          vangnetSleutel = sleutel;
          zetOpLijst(z.product, z.winkel).then(function (r) {
            bel('muisTekst', r.tekst);
            clientTekst('Zeg exact dit tegen Robert en niets anders: ' + r.tekst);
          });
        }
      }
      toolSleutel = '';
    }
  }
  function verbind() {
    var key = localStorage.getItem(LS_KEY) || '';
    if (!key) { status('Plak eerst je Gemini-sleutel hieronder en tik Bewaar.'); stopGesprek(); return; }
    if (poging >= LADDER.length) { status('Gemini verbinden mislukte. Controleer sleutel/internet en tik opnieuw.'); stopGesprek(); return; }
    var stap = LADDER[poging];
    status('Verbinden met Gemini…');
    ws = new WebSocket('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' + encodeURIComponent(key));
    ws.binaryType = 'arraybuffer';
    var setupTimer = setTimeout(function () { if (!setupKlaar && actief) { poging++; try { ws.close(); } catch (e) {} verbind(); } }, 12000);
    ws.onopen = function () { ws.send(setupJson(stap[0], stap[1])); };
    ws.onmessage = function (ev) {
      var tekst = typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data);
      try { verwerkBericht(JSON.parse(tekst)); } catch (e) {}
      if (setupKlaar) clearTimeout(setupTimer);
    };
    ws.onerror = function () {};
    ws.onclose = function (ev) {
      clearTimeout(setupTimer);
      if (!actief) return;
      if (!setupKlaar && poging < LADDER.length - 1) { poging++; verbind(); return; }
      stopGesprek('Verbinding gesloten' + (ev.reason ? ': ' + ev.reason : '') + '. Microfoon uit.');
    };
  }
  function startGesprek() {
    if (actief) { stopGesprek('Gestopt. Microfoon uit.'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      status('Microfoon niet beschikbaar in deze browser. Typ hieronder: zet pindakaas bij de aldi'); return;
    }
    actief = true; setupKlaar = false; poging = 0; greeted = false; inputTekst = '';
    $('figuur').classList.add('aan'); checklist(); status('Microfoon vragen…');
    playCtx = playCtx || new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
    playCtx.resume(); playNext = 0; playingUntil = 0;
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      .then(function (s) {
        if (!actief) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
        stream = s;
        actx = new (window.AudioContext || window.webkitAudioContext)();
        source = actx.createMediaStreamSource(stream);
        processor = actx.createScriptProcessor(4096, 1, 1);
        processor.onaudioprocess = function (e) { stuurAudio(e.inputBuffer.getChannelData(0), actx.sampleRate); };
        source.connect(processor); processor.connect(actx.destination);
        laatsteSpraak = Date.now();
        stilTimer = setInterval(function () {
          if (actief && setupKlaar && Date.now() - laatsteSpraak > 20000)
            stopGesprek('20 seconden stil. Microfoon uit.');
        }, 1000);
        verbind();
      })
      .catch(function () { stopGesprek('Microfoon geweigerd. Sta microfoon toe in de browser, of typ hieronder.'); });
  }
  function stopGesprek(melding) {
    actief = false; setupKlaar = false;
    if (stilTimer) { clearInterval(stilTimer); stilTimer = null; }
    if (processor) { try { processor.disconnect(); } catch (e) {} processor = null; }
    if (source) { try { source.disconnect(); } catch (e) {} source = null; }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    if (actx) { actx.close().catch(function () {}); actx = null; }
    if (ws) { try { ws.close(); } catch (e) {} ws = null; }
    $('figuur').classList.remove('aan'); checklist();
    if (melding) status(melding);
  }

  var installPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); installPrompt = e;
    var b = $('installeer'); if (b) b.style.display = '';
  });
  window.addEventListener('appinstalled', function () {
    installPrompt = null;
    var b = $('installeer'), h = $('installeerHulp');
    if (b) b.style.display = 'none';
    if (h) { h.style.display = 'block'; h.textContent = 'Geïnstalleerd ✓ Open Muis vanaf je beginscherm.'; }
  });
  function echtGeinstalleerd() {
    var ua = navigator.userAgent || '';
    if (/;\s*wv\)|WebView|Muse|FBAN|FBAV|Instagram|MicroMessenger|Line\//i.test(ua)) return false;
    if (/iphone|ipad|ipod/i.test(ua)) return window.navigator.standalone === true;
    return window.matchMedia('(display-mode: standalone)').matches && /[?&]bron=beginscherm(?:&|$)/.test(location.search);
  }
  function installeer() {
    var h = $('installeerHulp');
    if (echtGeinstalleerd()) {
      h.style.display = 'block'; h.textContent = 'Muis is al geïnstalleerd ✓'; return;
    }
    if (installPrompt) {
      installPrompt.prompt();
      installPrompt.userChoice.then(function (keuze) {
        if (keuze && keuze.outcome === 'accepted') { $('installeer').style.display = 'none'; }
        else { h.style.display = 'block'; h.textContent = 'Niet geïnstalleerd. Tik opnieuw op Installeren, of via Chrome ⋮ → App installeren.'; }
        installPrompt = null;
      });
      return;
    }
    h.style.display = 'block';
    h.textContent = /iphone|ipad|ipod/i.test(navigator.userAgent)
      ? 'Installeren: tik in Safari op Deel → Zet op beginscherm → Voeg toe.'
      : 'Installeren: tik in Chrome rechtsboven op ⋮ → App installeren (of: Toevoegen aan startscherm). Zie je dat niet, ververs de pagina en wacht even.';
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('versie').textContent = VERSIE;
    checklist();
    var bewaardeCode = (localStorage.getItem(LS_CODE) || '').trim();
    if (bewaardeCode) sleutelSync(bewaardeCode).then(function (r) {
      if (r && r.actie === 'opgehaald') status('Gemini-sleutel opgehaald ✓ Tik op Muis om te praten.');
      else if (r && r.actie === 'gepusht') status('Gemini-sleutel versleuteld gesynchroniseerd ✓ Tik op Muis om te praten.');
    }).catch(function () {});
    $('figuur').addEventListener('click', startGesprek);
    /* installeren: inline script in index.html (werkt ook als app.js hapert) */
    $('bewaar').addEventListener('click', bewaar);
    $('wis').addEventListener('click', wis);
    $('typKnop').addEventListener('click', function () {
      var z = parseZet($('typ').value);
      if (!z) { status('Typ bijvoorbeeld: zet pindakaas bij de aldi'); return; }
      bel('jijTekst', $('typ').value.trim()); status('Op lijst zetten…');
      zetOpLijst(z.product, z.winkel).then(function (r) { bel('muisTekst', r.tekst); status(r.tekst); });
    });
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
  });
}
