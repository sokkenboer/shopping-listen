// Kernlogica van de web-kast: pakket ontsleutelen (AES-GCM),
// zip parsen en catalogusregels. Werkt in de browser (window.Pakket)
// en in node (module.exports) zodat test/test.mjs dit kan testen.
// Geen sleutel of code wordt hier ooit gelogd of opgeslagen.
(function (root) {
  "use strict";

  function base64NaarBytes(b64) {
    var schoon = String(b64).replace(/\s+/g, "");
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(schoon, "base64"));
    }
    var bin = atob(schoon);
    var uit = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) uit[i] = bin.charCodeAt(i);
    return uit;
  }

  function bytesNaarBase64(bytes) {
    if (typeof Buffer !== "undefined") {
      return Buffer.from(bytes).toString("base64");
    }
    var s = "";
    var stap = 0x8000;
    for (var i = 0; i < bytes.length; i += stap) {
      s += String.fromCharCode.apply(
        null, bytes.subarray(i, i + stap));
    }
    return btoa(s);
  }

  function subtle() {
    var c = root.crypto || (typeof crypto !== "undefined" ? crypto : null);
    if (!c || !c.subtle) throw new Error("WebCrypto niet beschikbaar");
    return c.subtle;
  }

  // sleutel: CryptoKey of Uint8Array van 32 bytes.
  async function alsCryptoKey(sleutel) {
    if (sleutel && typeof sleutel === "object" &&
        sleutel.type === "secret") {
      return sleutel;
    }
    return subtle().importKey(
      "raw", sleutel, { name: "AES-GCM" }, false,
      ["decrypt", "encrypt"]);
  }

  // Pakketindeling: nonce(12) | tag(16) | ciphertext.
  // WebCrypto wil ciphertext+tag aaneen, dus tag achteraan plakken.
  async function ontsleutelPakket(pakket, sleutel) {
    var bytes = pakket instanceof Uint8Array
      ? pakket : new Uint8Array(pakket);
    if (bytes.length < 12 + 16) throw new Error("pakket te kort");
    var nonce = bytes.subarray(0, 12);
    var tag = bytes.subarray(12, 28);
    var ct = bytes.subarray(28);
    var data = new Uint8Array(ct.length + tag.length);
    data.set(ct, 0);
    data.set(tag, ct.length);
    var key = await alsCryptoKey(sleutel);
    var klaar = await subtle().decrypt(
      { name: "AES-GCM", iv: nonce }, key, data);
    return new Uint8Array(klaar);
  }

  // Omgekeerd, voor eigen foto's: zelfde indeling nonce|tag|ciphertext.
  async function versleutelPakket(plain, sleutel) {
    var bytes = plain instanceof Uint8Array
      ? plain : new Uint8Array(plain);
    var nonce = new Uint8Array(12);
    (root.crypto || crypto).getRandomValues(nonce);
    var key = await alsCryptoKey(sleutel);
    var klaar = new Uint8Array(await subtle().encrypt(
      { name: "AES-GCM", iv: nonce }, key, bytes));
    var ct = klaar.subarray(0, klaar.length - 16);
    var tag = klaar.subarray(klaar.length - 16);
    var uit = new Uint8Array(12 + 16 + ct.length);
    uit.set(nonce, 0);
    uit.set(tag, 12);
    uit.set(ct, 28);
    return uit;
  }

  // --- Zip parsen via central directory (stored + deflate) ---

  function leesU16(b, o) { return b[o] | (b[o + 1] << 8); }
  function leesU32(b, o) {
    return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) |
      (b[o + 3] << 24)) >>> 0;
  }

  // Geeft Map basename -> {methode, data (nog ingepakt), grootte}.
  function parseZip(bytes) {
    var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    // End Of Central Directory zoeken (laatste 64KB + 22).
    var eocd = -1;
    var start = Math.max(0, b.length - 22 - 65536);
    for (var i = b.length - 22; i >= start; i--) {
      if (leesU32(b, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("zip: einde niet gevonden");
    var aantal = leesU16(b, eocd + 10);
    var cdStart = leesU32(b, eocd + 16);
    var entries = new Map();
    var p = cdStart;
    for (var n = 0; n < aantal; n++) {
      if (leesU32(b, p) !== 0x02014b50) {
        throw new Error("zip: central directory kapot");
      }
      var methode = leesU16(b, p + 10);
      var ingepakt = leesU32(b, p + 20);
      var grootte = leesU32(b, p + 24);
      var naamLen = leesU16(b, p + 28);
      var extraLen = leesU16(b, p + 30);
      var commentLen = leesU16(b, p + 32);
      var lokaal = leesU32(b, p + 42);
      var naamBytes = b.subarray(p + 46, p + 46 + naamLen);
      var naam = new TextDecoder("utf-8").decode(naamBytes);
      var basis = naam.split("/").pop();
      // Lokale header: naam/extra-lengte kunnen afwijken van centraal.
      if (leesU32(b, lokaal) !== 0x04034b50) {
        throw new Error("zip: lokale header kapot");
      }
      var lNaamLen = leesU16(b, lokaal + 26);
      var lExtraLen = leesU16(b, lokaal + 28);
      var dataStart = lokaal + 30 + lNaamLen + lExtraLen;
      if (basis) {
        entries.set(basis, {
          methode: methode,
          grootte: grootte,
          data: b.subarray(dataStart, dataStart + ingepakt)
        });
      }
      p += 46 + naamLen + extraLen + commentLen;
    }
    return entries;
  }

  async function pakUit(entry) {
    if (entry.methode === 0) return new Uint8Array(entry.data);
    if (entry.methode === 8) {
      if (typeof DecompressionStream === "undefined") {
        throw new Error("deflate niet ondersteund");
      }
      var stroom = new Blob([entry.data]).stream()
        .pipeThrough(new DecompressionStream("deflate-raw"));
      var buf = await new Response(stroom).arrayBuffer();
      return new Uint8Array(buf);
    }
    throw new Error("zip: methode " + entry.methode + " niet ondersteund");
  }

  // Ontsleutel + parseer een pakket. Geeft catalogus (array outfits
  // {slug,cat,naam,alleenFull,nieuw}) en entries (Map, nog ingepakt;
  // foto's pas uitpakken als ze getoond worden).
  async function leesPakket(pakketBytes, sleutel) {
    var zipBytes = await ontsleutelPakket(pakketBytes, sleutel);
    var entries = parseZip(zipBytes);
    var catEntry = entries.get("catalog.json");
    if (!catEntry) throw new Error("catalogus ontbreekt");
    var catBytes = await pakUit(catEntry);
    var catalogus = JSON.parse(new TextDecoder("utf-8").decode(catBytes));
    if (!Array.isArray(catalogus)) throw new Error("catalogus geen lijst");
    catalogus = catalogus.map(function (o) {
      return {
        slug: String(o.slug),
        cat: String(o.cat),
        naam: String(o.naam),
        alleenFull: !!o.alleenFull,
        nieuw: !!o.nieuw
      };
    });
    return { catalogus: catalogus, entries: entries };
  }

  function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // Fotobestand bij een slug zoeken zonder vaste prefix aan te nemen:
  // "<iets>-<slug>.<ext>" of "<slug>.<ext>", hoofd-variant met
  // "-hoofd" voor de extensie. .webp heeft voorrang.
  function fotoEntry(entries, slug, hoofd) {
    var patroon = new RegExp(
      "(^|-)" + escapeRegex(slug) + (hoofd ? "-hoofd" : "") +
      "\\.([a-z0-9]+)$", "i");
    var beste = null;
    entries.forEach(function (entry, naam) {
      var m = patroon.exec(naam);
      if (!m) return;
      if (!hoofd && /-hoofd\.[a-z0-9]+$/i.test(naam)) return;
      if (!beste || m[2].toLowerCase() === "webp") {
        beste = { naam: naam, entry: entry };
      }
    });
    return beste;
  }

  async function fotoBytes(entries, slug, hoofd) {
    var gevonden = fotoEntry(entries, slug, hoofd);
    if (!gevonden) return null;
    return {
      naam: gevonden.naam,
      bytes: await pakUit(gevonden.entry)
    };
  }

  function mimeVanNaam(naam) {
    var ext = String(naam).split(".").pop().toLowerCase();
    var map = {
      webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg",
      png: "image/png", gif: "image/gif", avif: "image/avif"
    };
    return map[ext] || "application/octet-stream";
  }

  // --- Catalogusregels (zelfde als native) ---

  // weg/toegevoegd: Set van slugs (lokaal bewaard).
  // Nieuw dat nog niet is goedgekeurd staat alleen onder "nieuw".
  function zichtbaar(outfit, filterCat, weg, toegevoegd) {
    if (weg.has(outfit.slug)) return false;
    if (outfit.nieuw && !toegevoegd.has(outfit.slug)) {
      return filterCat === "nieuw";
    }
    return filterCat === null || filterCat === outfit.cat;
  }

  function filterReeks(outfits, filterCat, weg, toegevoegd) {
    return outfits.filter(function (u) {
      return zichtbaar(u, filterCat, weg, toegevoegd);
    });
  }

  function nieuwAantal(outfits, weg, toegevoegd) {
    return outfits.filter(function (u) {
      return u.nieuw && !weg.has(u.slug) && !toegevoegd.has(u.slug);
    }).length;
  }

  // --- Meer bruggen: parallelle banen over één versleuteld kanaal ---
  // Zelfde protocol als WensDelen in de app: hybride AES-256-GCM +
  // RSA-OAEP(SHA-256) naar Muse's publieke sleutel, status terug met
  // RSA-PSS-handtekening. De bus is één kanaal (lees-modificeer-
  // schrijf), dus schrijven wordt geserialiseerd om overschrijven te
  // voorkomen; verzoeken zelf lopen parallel, elk met eigen id, baan
  // en volgnummer, en pollen onafhankelijk (1s). Zo blokkeert een
  // traag antwoord de andere banen niet. Sneller dan de controle aan
  // Muse-kant (elke 5s) kan dit niet maken; onversleuteld nooit.
  function b64urlNaarBytes(s) {
    var b64 = String(s).replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    return base64NaarBytes(b64);
  }
  function nieuweId() {
    var c = root.crypto || crypto;
    if (c.randomUUID) return c.randomUUID();
    var b = new Uint8Array(16);
    c.getRandomValues(b);
    return Array.from(b, function (x) {
      return x.toString(16).padStart(2, "0");
    }).join("-");
  }

  function maakBrug(opties) {
    var busUrl = opties.busUrl;
    var fetchImpl = opties.fetchImpl ||
      (typeof fetch !== "undefined" ? fetch : null);
    var pollMs = opties.pollMs || 1000;
    var timeoutMs = opties.timeoutMs || 75000;
    var generatie = 0;
    var schrijfKeten = Promise.resolve();
    var volgPerBaan = {};
    var actief = new Map(); // id -> {resolve, timer}
    var voorlaadCache = new Map();
    var sleutelCache = {};

    async function publiekeSleutel(soort) {
      if (opties[soort + "Key"]) return opties[soort + "Key"];
      if (sleutelCache[soort]) return sleutelCache[soort];
      var jwk = { kty: "RSA", n: opties.pubN, e: opties.pubE,
        ext: true };
      var alg = soort === "oaep"
        ? { name: "RSA-OAEP", hash: "SHA-256" }
        : { name: "RSA-PSS", hash: "SHA-256" };
      var gebruik = soort === "oaep" ? ["encrypt"] : ["verify"];
      sleutelCache[soort] = await subtle().importKey(
        "jwk", jwk, alg, false, gebruik);
      return sleutelCache[soort];
    }

    async function versleutelVerzoek(plain) {
      var aes = await subtle().generateKey(
        { name: "AES-GCM", length: 256 }, true,
        ["encrypt", "decrypt"]);
      var iv = new Uint8Array(12);
      (root.crypto || crypto).getRandomValues(iv);
      var ct = new Uint8Array(await subtle().encrypt(
        { name: "AES-GCM", iv: iv }, aes,
        new TextEncoder().encode(JSON.stringify(plain))));
      var ruw = await subtle().exportKey("raw", aes);
      var wk = new Uint8Array(await subtle().encrypt(
        { name: "RSA-OAEP" }, await publiekeSleutel("oaep"), ruw));
      return { id: plain.id, at: plain.at, v: 2,
        soort: plain.soort,
        wk: bytesNaarBase64(wk), iv: bytesNaarBase64(iv),
        ct: bytesNaarBase64(ct) };
    }

    async function leesBus() {
      var r = await fetchImpl(
        busUrl + "?t=" + Date.now(),
        { cache: "no-store" });
      if (!r.ok) throw new Error("bus lezen mislukt");
      return r.json();
    }
    async function schrijfBus(bus) {
      var r = await fetchImpl(busUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bus)
      });
      return r.ok;
    }

    // Eén schrijver tegelijk: parallelle banen overschrijven elkaar
    // zo nooit in de bus. Alle bestaande arrays blijven behouden.
    function zetInBus(entry) {
      var taak = schrijfKeten.then(async function () {
        for (var poging = 0; poging < 3; poging++) {
          var bus = await leesBus();
          if (!bus || typeof bus !== "object") bus = {};
          var wensen = Array.isArray(bus.wensen) ? bus.wensen : [];
          if (!wensen.some(function (o) {
            return o && o.id === entry.id;
          })) wensen.push(entry);
          while (wensen.length > 50) wensen.shift();
          bus.wensen = wensen;
          bus.v = 1;
          if (await schrijfBus(bus)) {
            var terug = await leesBus();
            var tw = Array.isArray(terug.wensen)
              ? terug.wensen : [];
            if (tw.some(function (o) {
              return o && o.id === entry.id;
            })) return true;
          }
          await new Promise(function (res) {
            setTimeout(res, 600 * (poging + 1));
          });
        }
        return false;
      });
      schrijfKeten = taak.catch(function () { return false; });
      return taak;
    }

    async function statusKlopt(s) {
      try {
        var kern = JSON.stringify({ id: s.id, status: s.status,
          tekst: s.tekst, at: s.at });
        return await subtle().verify(
          { name: "RSA-PSS", saltLength: 32 },
          await publiekeSleutel("pss"),
          base64NaarBytes(s.sig),
          new TextEncoder().encode(kern));
      } catch (e) { return false; }
    }

    // baan: "typ" of "voorladen-1" enz. opties: {aan, onStatus}
    function stuur(baan, tekst, opt) {
      opt = opt || {};
      var mijnGeneratie = generatie;
      var volg = (volgPerBaan[baan] =
        (volgPerBaan[baan] || 0) + 1);
      var id = nieuweId();
      var schoon = String(tekst || "").trim().slice(0, 4000);
      if (!schoon) {
        return Promise.resolve({ id: id, baan: baan, volg: volg,
          status: "fout", tekst: "Lege tekst." });
      }
      var plain = { v: 1, id: id, at: Date.now(),
        bron: "kast-web", toestel: "toestel",
        wens: schoon, soort: "opdracht", opdracht: schoon,
        aan: opt.aan || "Fleur", kort: false,
        baan: baan, volg: volg };
      return new Promise(function (resolve) {
        var klaar = false;
        function rondAf(status, antwoord) {
          if (klaar) return;
          klaar = true;
          actief.delete(id);
          resolve({ id: id, baan: baan, volg: volg,
            status: status, tekst: antwoord || "" });
        }
        actief.set(id, { rondAf: rondAf });
        var deadline = Date.now() + timeoutMs;
        (async function () {
          try {
            if (opt.onStatus) opt.onStatus("Momentje…");
            var entry = await versleutelVerzoek(plain);
            if (mijnGeneratie !== generatie) {
              return rondAf("gewist");
            }
            if (!(await zetInBus(entry))) {
              return rondAf("fout",
                "Versturen lukte niet, probeer opnieuw.");
            }
            if (opt.onStatus) {
              opt.onStatus("Momentje… nog bezig");
            }
            while (Date.now() < deadline) {
              if (mijnGeneratie !== generatie) {
                return rondAf("gewist");
              }
              await new Promise(function (res) {
                setTimeout(res, pollMs);
              });
              var bus;
              try { bus = await leesBus(); }
              catch (e) { continue; }
              var arr = Array.isArray(bus.status)
                ? bus.status : [];
              var beste = null;
              for (var i = 0; i < arr.length; i++) {
                var s = arr[i];
                if (s && s.id === id &&
                    (!beste || s.at >= beste.at)) beste = s;
              }
              if (beste && await statusKlopt(beste)) {
                if (beste.status === "klaar") {
                  return rondAf("klaar", beste.tekst);
                }
                if (beste.status === "fout") {
                  return rondAf("fout", beste.tekst);
                }
                if (opt.onStatus) {
                  opt.onStatus("Momentje… " +
                    (beste.tekst || "bezig"));
                }
              }
            }
            rondAf("timeout",
              "Nog geen antwoord. Probeer het zo opnieuw.");
          } catch (e) {
            rondAf("fout",
              "Versturen lukte niet, probeer opnieuw.");
          }
        })();
      });
    }

    // Voorladen: per keuze een eigen baan, parallel, gecachet.
    // Geeft [{keuze, belofte}] terug; tikken wacht dan alleen nog
    // op wat al onderweg is.
    function voorladen(keuzes, context, opt) {
      return keuzes.map(function (keuze, i) {
        var sleutel = context + "\n" + keuze;
        if (!voorlaadCache.has(sleutel)) {
          voorlaadCache.set(sleutel, stuur(
            "voorladen-" + (i + 1),
            context + "\nKeuze: " + keuze, opt));
        }
        return { keuze: keuze,
          belofte: voorlaadCache.get(sleutel) };
      });
    }

    function wis() {
      generatie++;
      voorlaadCache.clear();
      actief.forEach(function (a) { a.rondAf("gewist"); });
      actief.clear();
    }

    return { stuur: stuur, voorladen: voorladen, wis: wis,
      actiefAantal: function () { return actief.size; } };
  }

  // Verhaal-antwoord splitsen: lopende tekst + regels "KEUS: ...".
  // "Beide" staat er altijd bij; zonder keuzes komen er vaste.
  function parseVerhaal(tekst) {
    var regels = String(tekst || "").split(/\r?\n/);
    var verhaal = [];
    var keuzes = [];
    regels.forEach(function (r) {
      var m = r.match(/^\s*KEUS:\s*(.+?)\s*$/i);
      if (m) keuzes.push(m[1]);
      else verhaal.push(r);
    });
    keuzes = keuzes.filter(function (k, i) {
      return keuzes.indexOf(k) === i;
    }).slice(0, 4);
    if (!keuzes.some(function (k) {
      return k.toLowerCase() === "beide";
    })) keuzes.push("Beide");
    return { verhaal: verhaal.join("\n").trim(), keuzes: keuzes };
  }


  // --- Code in de browser (hele RR webapp) ---
  // De code zelf wordt nooit opgeslagen of gelogd. Alleen een
  // PBKDF2-hash met eigen salt blijft op het toestel, zoals in de
  // app. De pakketsleutel staat nooit in deze code: hij kan alleen
  // gewikkeld (versleuteld met een uit de code afgeleide sleutel)
  // op het toestel staan, na een eenmalige koppeling via de app.
  function normaliseerCode(code) {
    return String(code == null ? "" : code).trim().toLowerCase();
  }
  async function leidAf(code, salt, iteraties, gebruik) {
    var basis = await subtle().importKey(
      "raw", new TextEncoder().encode(normaliseerCode(code)),
      "PBKDF2", false, ["deriveBits", "deriveKey"]);
    if (gebruik === "bits") {
      var bits = await subtle().deriveBits(
        { name: "PBKDF2", salt: salt, iterations: iteraties,
          hash: "SHA-256" }, basis, 256);
      return new Uint8Array(bits);
    }
    return subtle().deriveKey(
      { name: "PBKDF2", salt: salt, iterations: iteraties,
        hash: "SHA-256" }, basis,
      { name: "AES-GCM", length: 256 }, false,
      ["encrypt", "decrypt"]);
  }
  // Hash om de code te controleren, zelfde vorm als de app:
  // PBKDF2-HMAC-SHA256, 120000 rondes, 256 bits.
  function codeHash(code, salt) {
    return leidAf(code, salt, 120000, "bits");
  }
  // Sleutel om een gewikkelde pakketsleutel te openen en eigen
  // foto's in de browser te versleutelen: meer rondes, eigen salt.
  function codeSleutel(code, salt) {
    return leidAf(code, salt, 600000, "key");
  }
  async function wikkelSleutel(sleutelBytes, kek) {
    return versleutelPakket(sleutelBytes, kek);
  }
  async function ontwikkelSleutel(gewikkeld, kek) {
    var bytes = await ontsleutelPakket(gewikkeld, kek);
    if (bytes.length !== 32) throw new Error("sleutel klopt niet");
    return bytes;
  }
  function gelijkeBytes(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    var verschil = 0;
    for (var i = 0; i < a.length; i++) verschil |= a[i] ^ b[i];
    return verschil === 0;
  }

  // --- Eenmalige koppeling via de Muse-app ---
  // Browser maakt een sleutelpaar; alleen de publieke sleutel +
  // nonce + vervaltijd gaan naar de bus. De koppelcode is een
  // korte hash van publieke sleutel + nonce: Robert zegt hem in
  // de Muse-app, daar wordt de pakketsleutel alleen versleuteld
  // met die publieke sleutel teruggestuurd. Sleutel zelf staat
  // nooit in pagina, chat, link of log. Privésleutel blijft
  // alleen in het geheugen van dit scherm.
  var KOPPEL_ALFABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  async function koppelCodeVoor(pubN, nonceB64) {
    var data = new TextEncoder().encode(pubN + "." + nonceB64);
    var hash = new Uint8Array(await subtle().digest("SHA-256", data));
    var code = "";
    for (var i = 0; i < 10; i++) {
      code += KOPPEL_ALFABET[hash[i] % KOPPEL_ALFABET.length];
    }
    return code.slice(0, 5) + "-" + code.slice(5);
  }
  async function maakKoppelVerzoek(nu) {
    var paar = await subtle().generateKey(
      { name: "RSA-OAEP", modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
    var jwk = await subtle().exportKey("jwk", paar.publicKey);
    var nonce = new Uint8Array(16);
    (root.crypto || crypto).getRandomValues(nonce);
    var nonceB64 = bytesNaarBase64(nonce);
    var idBytes = new Uint8Array(12);
    (root.crypto || crypto).getRandomValues(idBytes);
    var verzoek = {
      id: bytesNaarBase64(idBytes),
      pub: { kty: "RSA", n: jwk.n, e: jwk.e },
      nonce: nonceB64,
      verloopt: (nu || Date.now()) + 5 * 60 * 1000
    };
    return {
      verzoek: verzoek,
      prive: paar.privateKey,
      code: await koppelCodeVoor(jwk.n, nonceB64)
    };
  }
  async function versleutelVoorKoppeling(pub, sleutelBytes) {
    var sleutel = await subtle().importKey(
      "jwk", { kty: "RSA", n: pub.n, e: pub.e, ext: true },
      { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
    var ct = await subtle().encrypt(
      { name: "RSA-OAEP" }, sleutel, sleutelBytes);
    return bytesNaarBase64(new Uint8Array(ct));
  }
  async function ontsleutelKoppeling(prive, ctB64) {
    var bytes = new Uint8Array(await subtle().decrypt(
      { name: "RSA-OAEP" }, prive, base64NaarBytes(ctB64)));
    if (bytes.length !== 32) throw new Error("sleutel klopt niet");
    return bytes;
  }

  var api = {
    base64NaarBytes: base64NaarBytes,
    bytesNaarBase64: bytesNaarBase64,
    ontsleutelPakket: ontsleutelPakket,
    versleutelPakket: versleutelPakket,
    parseZip: parseZip,
    pakUit: pakUit,
    leesPakket: leesPakket,
    fotoEntry: fotoEntry,
    fotoBytes: fotoBytes,
    mimeVanNaam: mimeVanNaam,
    zichtbaar: zichtbaar,
    filterReeks: filterReeks,
    nieuwAantal: nieuwAantal,
    maakBrug: maakBrug,
    parseVerhaal: parseVerhaal,
    normaliseerCode: normaliseerCode,
    codeHash: codeHash,
    codeSleutel: codeSleutel,
    wikkelSleutel: wikkelSleutel,
    ontwikkelSleutel: ontwikkelSleutel,
    gelijkeBytes: gelijkeBytes,
    koppelCodeVoor: koppelCodeVoor,
    maakKoppelVerzoek: maakKoppelVerzoek,
    versleutelVoorKoppeling: versleutelVoorKoppeling,
    ontsleutelKoppeling: ontsleutelKoppeling
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.Pakket = api;
})(typeof window !== "undefined" ? window : globalThis);
