// Hele RR als webapp in de browser, en dezelfde pagina ingebouwd
// in de app. In de app komt de pakketsleutel via de brug
// (KastBrug.sleutel) na codecontrole daar. In de browser voert
// Robert zijn code hier in: alleen een hash blijft op het
// toestel, de pakketsleutel staat nooit in deze code en kan
// alleen gewikkeld op het toestel staan na een eenmalige
// koppeling via de app. Verkeerde code: alleen de saaie
// zelftestuitslag. Sluiten wist de sleutel en gaat terug naar
// het gewone blauwe scherm.
"use strict";

const CONFIG = { versieId: "1vSalTFLK2rS7YR_XFg7MPZ_88tNaoweA", basisId: "1aWZv-dLfvEQozF-HFlTWhoU6EEQibk1D", versie: "v1.6" };

// Brug naar Muse: zelfde bus + publieke sleutel als WensDelen in de
// app (publiek mag in code). Tekst gaat alleen versleuteld weg;
// antwoorden tellen alleen met geldige handtekening.
const BRUG = {
  busUrl: "https://api.npoint.io/97a26894ec2d51bf5d4a",
  pubN: "10Mog5iIXUSUVlUIgKnwCMwT1NM8ybPPNdZc9VjQ4XOXe_65N8wf2v8kus9wYE8_eDmWF0XHDCN-ZcJ2BedwN-iG0iqbsx4R5mZfi_pUiezLEVaBf7N-SJmSj362T_xDnoQvyK6X_6rhdKa9nwXRHSBWRlsMkCTYZjCnotpcXr7952lkpzz9eXevmBJ5jnKTP15LiTTxROOIi7QBIYHMuD3h39xgJjdK2t4KyV--ffSGlpL2P8ddMTTwjtPdjuXipbHXZhdYf02g4rGwSGNhq8k67Jh5vpMeLfY8YZ-3j6TuYUIbz2Muneov3gNQI5D0hKJv7bBsCHz-2oa4Pne9lQ",
  pubE: "AQAB"
};
let brugBanen = null;
function krijgBrug() {
  if (!brugBanen) brugBanen = Pakket.maakBrug(BRUG);
  return brugBanen;
}

const CATEGORIEEN = [
  ["badpak", "Badpak"],
  ["bikini", "Bikini"],
  ["dagelijks", "Dagelijks"],
  ["handdoek", "Handdoek"],
  ["jurkjes", "Jurkjes"],
  ["lingerie", "Lingerie"],
  ["nachtgoed", "Nachtgoed"],
  ["eigen", "Eigen"]
];

const $ = (id) => document.getElementById(id);
const brug = (typeof window !== "undefined" && window.KastBrug &&
  typeof window.KastBrug.sleutel === "function") ? window.KastBrug : null;

let cryptoKey = null;      // pakketsleutel, alleen in geheugen
let eigenKey = null;       // browser: eigen foto's, uit de code
let outfits = [];          // catalogus + eigen
let entries = new Map();   // zip-entries uit basis + stukjes (ingepakt)
let eigenData = new Map(); // slug -> {data:ArrayBuffer versleuteld, mime}
let filterCat = null;
let reeks = [];
let index = 0;
let hoofd = false;
let speelt = false;
let speelTimer = null;
let huidigeBlobUrl = null;
let voorbeeldBlobUrl = null;
let voorbeeldFoto = null;  // {bytes, mime, titel} van web, nog niet bewaard
let zoom = 1, panX = 0, panY = 0;

// Screenshot alleen op het foutscherm (Roberts keuze 20:14):
// overal in de kast blijft FLAG_SECURE aan. Bij elk ander scherm
// eerst beveiliging aan, dan pas wisselen; het foutscherm zet
// hem pas uit als alleen de fouttekst in beeld staat.
function meldScreenshot(toestaan) {
  try {
    if (brug && typeof brug.screenshotToestaan === "function") {
      brug.screenshotToestaan(!!toestaan);
    }
  } catch (e) { /* beveiliging blijft dan aan */ }
}
function toonScherm(id) {
  if (id !== "bezig") meldScreenshot(false);
  document.querySelectorAll(".scherm").forEach((s) =>
    s.classList.toggle("actief", s.id === id));
}

function leesSet(sleutel) {
  try {
    return new Set(JSON.parse(localStorage.getItem(sleutel) || "[]"));
  } catch (e) { return new Set(); }
}
function bewaarSet(sleutel, set) {
  try { localStorage.setItem(sleutel, JSON.stringify([...set])); }
  catch (e) { /* opslag vol/uit: likes blijven dan alleen deze sessie */ }
}
let likes = leesSet("kast-likes");
let wegSet = leesSet("kast-weg");
let toegevoegdSet = leesSet("kast-toegevoegd");

// --- IndexedDB: versleutelde pakketten + versleutelde eigen foto's.
// Ontsleutelde foto's worden nooit persistent bewaard. ---
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("kast", 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("pakketten")) {
        db.createObjectStore("pakketten");
      }
      if (!db.objectStoreNames.contains("eigen")) {
        db.createObjectStore("eigen");
      }
      if (!db.objectStoreNames.contains("sleutel")) {
        db.createObjectStore("sleutel");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbDoe(store, modus, actie) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, modus);
    const req = actie(tx.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}
const idbLees = (store, sleutel) =>
  idbDoe(store, "readonly", (s) => s.get(sleutel));
const idbSchrijf = (store, sleutel, waarde) =>
  idbDoe(store, "readwrite", (s) => s.put(waarde, sleutel));
const idbAlleSleutels = (store) =>
  idbDoe(store, "readonly", (s) => s.getAllKeys());
const idbVerwijder = (store, sleutel) =>
  idbDoe(store, "readwrite", (s) => s.delete(sleutel));

// --- Brug-callbacks (deel C roept deze window-functies aan) ---
const wachtenden = new Map();
let callbackTeller = 0;
function brugAanroep(start) {
  return new Promise((resolve) => {
    const id = "cb" + (++callbackTeller);
    const timer = setTimeout(() => {
      wachtenden.delete(id);
      resolve(null);
    }, 60000);
    wachtenden.set(id, (waarde) => {
      clearTimeout(timer);
      resolve(waarde);
    });
    try { start(id); } catch (e) {
      clearTimeout(timer);
      wachtenden.delete(id);
      resolve(null);
    }
  });
}
window.kastFotoKlaar = function (callbackId, base64OfNull) {
  const w = wachtenden.get(callbackId);
  if (w) { wachtenden.delete(callbackId); w(base64OfNull); }
};
window.kastZoekKlaar = function (callbackId, jsonOfNull) {
  const w = wachtenden.get(callbackId);
  if (w) { wachtenden.delete(callbackId); w(jsonOfNull); }
};
// Pakket komt in stukjes base64 via de app-brug (Android downloadt
// zelf van Drive; fetch vanuit de pagina naar Drive bleek op het
// toestel niet betrouwbaar). klaar=1 bij het laatste stukje,
// fout=1 als ophalen mislukte.
const pakketWachtenden = new Map();
window.kastPakketKlaar = function (callbackId, deel, base64Deel,
    klaar, fout) {
  const w = pakketWachtenden.get(callbackId);
  if (w) w(deel, base64Deel, klaar, fout);
};
function haalViaBrug(id) {
  return new Promise((resolve, reject) => {
    if (!brug || typeof brug.haalPakket !== "function") {
      reject(new Error("brug mist"));
      return;
    }
    const callbackId = "pk" + (++callbackTeller);
    const delen = [];
    let verwacht = 0;
    const timer = setTimeout(() => {
      pakketWachtenden.delete(callbackId);
      reject(new Error("ophalen duurde te lang"));
    }, 180000);
    pakketWachtenden.set(callbackId, (deel, base64Deel, klaar,
        fout) => {
      if (fout) {
        clearTimeout(timer);
        pakketWachtenden.delete(callbackId);
        reject(new Error("ophalen mislukt"));
        return;
      }
      if (deel !== verwacht) {
        clearTimeout(timer);
        pakketWachtenden.delete(callbackId);
        reject(new Error("deel ontbreekt"));
        return;
      }
      verwacht++;
      if (base64Deel) delen.push(Pakket.base64NaarBytes(base64Deel));
      if (klaar) {
        clearTimeout(timer);
        pakketWachtenden.delete(callbackId);
        let totaal = 0;
        for (const d of delen) totaal += d.length;
        const uit = new Uint8Array(totaal);
        let pos = 0;
        for (const d of delen) { uit.set(d, pos); pos += d.length; }
        resolve(uit);
      }
    });
    try { brug.haalPakket(id, callbackId); }
    catch (e) {
      clearTimeout(timer);
      pakketWachtenden.delete(callbackId);
      reject(e);
    }
  });
}
function kastFout(reden) {
  const e = new Error(reden);
  e.reden = reden;
  return e;
}

// --- Saaie zelftest (zonder brug) ---
function toonZelftest() {
  toonScherm("zelftest");
  const delen = [
    "netwerk " + (navigator.onLine ? "aan" : "uit"),
    "opslag " + (typeof indexedDB !== "undefined" ? "ok" : "uit"),
    "versie " + CONFIG.versie
  ];
  $("zelftest-uitslag").textContent =
    "Zelftest klaar · " + delen.join(" · ");
}
$("zelftest-terug").addEventListener("click", () => {
  if (brug && typeof brug.sluiten === "function") brug.sluiten();
  else toonScherm("blauw");
});

// --- Pakketten ophalen via de app-brug, cache in IndexedDB ---
// De pagina fetcht zelf niets meer van Drive: Android downloadt
// alleen de toegestane Drive-ids en geeft de versleutelde bytes
// in stukjes terug. Ontsleutelen gebeurt hier, zoals voorheen.
async function haalViaFetch(id) {
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(id)) {
    throw new Error("id klopt niet");
  }
  const antwoord = await fetch(
    "https://drive.usercontent.google.com/download?id=" +
    encodeURIComponent(id) + "&export=download&confirm=t",
    { cache: "no-store" });
  if (!antwoord.ok) throw new Error("ophalen mislukt");
  return new Uint8Array(await antwoord.arrayBuffer());
}
function haalBytes(id) {
  return (brug && typeof brug.haalPakket === "function")
    ? haalViaBrug(id) : haalViaFetch(id);
}

async function haalPakket(id) {
  const bewaard = await idbLees("pakketten", id).catch(() => null);
  if (bewaard) return new Uint8Array(bewaard);
  const bytes = await haalBytes(id);
  if (!bytes || bytes.length === 0) throw new Error("leeg pakket");
  // Versleuteld pakket bewaren mag; ontsleuteld nooit.
  await idbSchrijf("pakketten", id,
    bytes.buffer.slice(bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength)).catch(() => {});
  return bytes;
}

async function haalVersieInfo() {
  // versie.json vers via de brug; lukt dat niet (offline), dan
  // de laatst bekende stukjes uit lokale opslag gebruiken.
  try {
    const bytes = await haalBytes(CONFIG.versieId);
    const info = JSON.parse(new TextDecoder().decode(bytes));
    const stukjes = Array.isArray(info.stukjes) ? info.stukjes : [];
    try {
      localStorage.setItem("kast-stukjes", JSON.stringify(stukjes));
    } catch (e) { /* niet erg */ }
    return stukjes;
  } catch (e) {
    try {
      return JSON.parse(localStorage.getItem("kast-stukjes") || "[]");
    } catch (e2) { return []; }
  }
}

function bezig(titel, tekst, metKnoppen) {
  toonScherm("bezig");
  $("bezig-titel").textContent = titel;
  $("bezig-tekst").textContent = tekst || "";
  $("bezig-knop").hidden = !metKnoppen;
  $("bezig-sluit").hidden = !metKnoppen;
  // Alleen het foutscherm (met knoppen) mag een screenshot;
  // het Bezig-scherm en de rest van de kast niet.
  meldScreenshot(!!metKnoppen);
}
$("bezig-knop").addEventListener("click", () => startKast());
$("bezig-sluit").addEventListener("click", () => sluiten());

// Eenmalige koppeling via de Muse-app: verzoek naar de bus,
// koppelcode in beeld, wachten op versleuteld antwoord. Daarna
// gewikkeld onder de code bewaren; volgende keer alleen code.
async function koppelViaApp() {
  const gemaakt = await Pakket.maakKoppelVerzoek();
  const verzoek = gemaakt.verzoek;
  bezig("Koppelen nodig",
    "Zeg deze koppelcode in de Muse-app:\n\n" + gemaakt.code +
    "\n\nDe code is 5 minuten geldig. Dit scherm wacht vanzelf.",
    true);
  const zetVerzoek = async () => {
    const r = await fetch(BRUG.busUrl + "?t=" + Date.now(),
      { cache: "no-store" });
    const bus = r.ok ? await r.json() : {};
    const lijst = (Array.isArray(bus.koppeling)
      ? bus.koppeling : [])
      .filter((o) => o && o.verloopt > Date.now() &&
        o.id !== verzoek.id);
    lijst.push(verzoek);
    bus.koppeling = lijst.slice(-10);
    bus.v = 1;
    const w = await fetch(BRUG.busUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bus)
    });
    if (!w.ok) throw new Error("bus schrijven mislukt");
  };
  await zetVerzoek();
  while (Date.now() < verzoek.verloopt) {
    await new Promise((res) => setTimeout(res, 3000));
    let bus = null;
    try {
      const r = await fetch(BRUG.busUrl + "?t=" + Date.now(),
        { cache: "no-store" });
      if (r.ok) bus = await r.json();
    } catch (e) { /* opnieuw proberen */ }
    const antwoorden = bus && Array.isArray(bus.koppelingAntwoord)
      ? bus.koppelingAntwoord : [];
    const antwoord = antwoorden.find((o) => o && o.id === verzoek.id);
    if (antwoord && antwoord.ct) {
      const sleutelBytes = await Pakket.ontsleutelKoppeling(
        gemaakt.prive, antwoord.ct);
      const gewikkeld = await Pakket.wikkelSleutel(
        sleutelBytes, eigenKey);
      await idbSchrijf("sleutel", "gewikkeld", gewikkeld.buffer);
      return sleutelBytes;
    }
  }
  throw kastFout("De koppelcode is verlopen. Tik Opnieuw " +
    "voor een nieuwe code.");
}

async function startKast() {
  bezig("Bezig…", "Kast openen");
  try {
    if (!cryptoKey) {
      let sleutelBytes = null;
      if (brug) {
        let b64 = null;
        try { b64 = brug.sleutel(); } catch (e) { b64 = null; }
        if (b64) sleutelBytes = Pakket.base64NaarBytes(b64);
      } else if (eigenKey) {
        // Browser: alleen een gewikkelde sleutel op dit toestel,
        // geopend met de code. Staat die er niet, dan eerlijk
        // zeggen dat de kast hier nog niet gekoppeld is; de
        // sleutel zelf staat nooit in deze pagina.
        const gewikkeld = await idbLees("sleutel", "gewikkeld")
          .catch(() => null);
        if (!gewikkeld) {
          sleutelBytes = await koppelViaApp();
        } else {
          try {
            sleutelBytes = await Pakket.ontwikkelSleutel(
              new Uint8Array(gewikkeld), eigenKey);
          } catch (e) { sleutelBytes = null; }
        }
      }
      if (!sleutelBytes) throw kastFout(
        "De sleutel ontbreekt. Sluit de kast en open hem opnieuw " +
        "met je code.");
      if (sleutelBytes.length !== 32) throw kastFout(
        "De sleutel klopt niet. Sluit de kast en open hem " +
        "opnieuw met je code.");
      try {
        cryptoKey = await crypto.subtle.importKey(
          "raw", sleutelBytes, { name: "AES-GCM" }, false,
          ["decrypt", "encrypt"]);
      } catch (e) {
        throw kastFout(
          "De sleutel klopt niet. Sluit de kast en open hem " +
          "opnieuw met je code.");
      } finally {
        sleutelBytes.fill(0);
      }
    }
    const stukjes = await haalVersieInfo();
    const ids = [CONFIG.basisId, ...stukjes];
    const perSlug = new Map();
    entries = new Map();
    for (let i = 0; i < ids.length; i++) {
      bezig("Bezig…", "Deel " + (i + 1) + " van " + ids.length + " laden");
      let pakketBytes;
      try {
        pakketBytes = await haalPakket(ids[i]);
      } catch (e) {
        throw kastFout("Pakket ophalen lukte niet, deel " +
          (i + 1) + " van " + ids.length + ". Probeer opnieuw.");
      }
      let gelezen;
      try {
        gelezen = await Pakket.leesPakket(pakketBytes, cryptoKey);
      } catch (e) {
        throw kastFout("Ontsleutelen lukte niet, deel " +
          (i + 1) + " van " + ids.length + ". Probeer opnieuw.");
      }
      // Later stukje wint bij dezelfde slug/bestandsnaam.
      for (const u of gelezen.catalogus) perSlug.set(u.slug, u);
      gelezen.entries.forEach((entry, naam) => entries.set(naam, entry));
    }
    outfits = [...perSlug.values()];
    try {
      await laadEigen();
    } catch (e) {
      throw kastFout(
        "Eigen foto's laden lukte niet. Probeer opnieuw.");
    }
    openReeks(null);
  } catch (e) {
    // Fout na juiste code: eerlijke reden, geen saaie zelftest
    // en geen vage verbindingstekst.
    bezig("Openen lukte niet",
      (e && e.reden) ? e.reden
        : "Er ging iets mis bij het openen. Probeer opnieuw.",
      true);
  }
}

async function laadEigen() {
  eigenData = new Map();
  outfits = outfits.filter((u) => u.cat !== "eigen");
  const slugs = await idbAlleSleutels("eigen");
  for (const slug of slugs) {
    const record = await idbLees("eigen", slug).catch(() => null);
    if (!record) continue;
    eigenData.set(slug, record);
    outfits.push({
      slug: slug, cat: "eigen", naam: record.naam || "Eigen foto",
      alleenFull: true, nieuw: false
    });
  }
}

// --- Kast-overzicht ---
function catNaam(id) {
  if (id === null) return "Alles door elkaar";
  if (id === "nieuw") return "Nieuw";
  const gevonden = CATEGORIEEN.find(([c]) => c === id);
  return gevonden ? gevonden[1] : "Kast";
}

// Oude kast als hoofdscherm: foto groot, categorieen en alleen
// Roberts gevraagde knoppen in het Kast-menu linksboven, zoals
// de native kast. Geen paarse balken-hoofdscherm meer.
function bouwKastMenu() {
  const lijst = $("kast-lijst");
  lijst.innerHTML = "";
  const maakKnop = (tekst, actie) => {
    const b = document.createElement("button");
    b.textContent = tekst;
    b.addEventListener("click", actie);
    lijst.appendChild(b);
    return b;
  };
  const kies = (cat) => { $("kast-menu").hidden = true; openReeks(cat); };
  maakKnop("Alles door elkaar", () => kies(null));
  for (const [cat, naam] of CATEGORIEEN) {
    maakKnop(naam, () => kies(cat));
  }
  if (Pakket.nieuwAantal(outfits, wegSet, toegevoegdSet) > 0) {
    maakKnop("Nieuw", () => kies("nieuw"));
  }
  maakKnop("Verhaal", () => {
    $("kast-menu").hidden = true; openVerhaal();
  });
  maakKnop("Eigen foto toevoegen", () => {
    $("kast-menu").hidden = true; $("eigen-bestand").click();
  });
  maakKnop("Web zoeken", () => {
    $("kast-menu").hidden = true;
    toonScherm("zoek");
    $("zoek-status").textContent = "";
  });
}
function toonKastOverzicht(statusTekst) {
  stopSpeel();
  toonScherm("foto");
  bouwKastMenu();
  $("kast-status").textContent = statusTekst || "";
  $("kast-menu").hidden = false;
  if (reeks.length) toonFoto();
}
function terugNaarFoto(menuOpen) {
  toonScherm("foto");
  bouwKastMenu();
  $("kast-menu").hidden = !menuOpen;
  if (reeks.length) toonFoto();
}

// --- Foto-scherm ---
function openReeks(cat) {
  filterCat = cat;
  index = 0;
  hoofd = false;
  bouwReeks();
  if (reeks.length === 0) {
    toonScherm("foto");
    $("foto-titel").textContent = "Leeg";
    $("beeld").src = "";
    toonKastOverzicht(catNaam(cat) + " is leeg.");
    return;
  }
  toonScherm("foto");
  toonFoto();
}

function bouwReeks() {
  reeks = Pakket.filterReeks(outfits, filterCat, wegSet, toegevoegdSet);
  if (index >= reeks.length) index = Math.max(0, reeks.length - 1);
}

function heeftHoofd(u) {
  return !u.alleenFull && !!Pakket.fotoEntry(entries, u.slug, true);
}

function stap(richting) {
  if (reeks.length === 0) return;
  const u = reeks[index];
  if (richting > 0 && !hoofd && heeftHoofd(u)) {
    hoofd = true;
  } else if (richting < 0 && hoofd) {
    hoofd = false;
  } else {
    index = (index + richting + reeks.length) % reeks.length;
    hoofd = richting < 0 && heeftHoofd(reeks[index]);
  }
  zoom = 1; panX = 0; panY = 0;
  toonFoto();
}

async function fotoBlobUrl(u) {
  if (u.cat === "eigen") {
    const record = eigenData.get(u.slug);
    if (!record) return null;
    const bytes = await Pakket.ontsleutelPakket(
      new Uint8Array(record.data), eigenKey || cryptoKey);
    return URL.createObjectURL(
      new Blob([bytes], { type: record.mime || "image/jpeg" }));
  }
  let gevonden = await Pakket.fotoBytes(entries, u.slug, hoofd);
  if (!gevonden && hoofd) {
    gevonden = await Pakket.fotoBytes(entries, u.slug, false);
  }
  if (!gevonden) return null;
  return URL.createObjectURL(new Blob([gevonden.bytes],
    { type: Pakket.mimeVanNaam(gevonden.naam) }));
}

let toonTeller = 0;
async function toonFoto() {
  const mijnBeurt = ++toonTeller;
  if (reeks.length === 0) {
    $("foto-titel").textContent = "Leeg";
    $("beeld").src = "";
    return;
  }
  const u = reeks[index];
  pasZoomToe();
  $("foto-kast").textContent =
    (filterCat === null ? "Kast" : catNaam(filterCat)) + " \u25be";
  $("foto-titel").textContent =
    u.naam + "  ·  " + (index + 1) + "/" + reeks.length;
  const isNieuw = u.nieuw && !toegevoegdSet.has(u.slug) &&
    !wegSet.has(u.slug);
  $("onder-nieuw").hidden = !isNieuw;
  $("onder-normaal").hidden = isNieuw;
  $("foto-hart").textContent = likes.has(u.slug) ? "🩷" : "🤍";
  let url = null;
  try { url = await fotoBlobUrl(u); } catch (e) { url = null; }
  if (mijnBeurt !== toonTeller) {
    if (url) URL.revokeObjectURL(url);
    return;
  }
  if (huidigeBlobUrl) URL.revokeObjectURL(huidigeBlobUrl);
  huidigeBlobUrl = url;
  $("beeld").src = url || "";
  if (!url) $("foto-titel").textContent = u.naam + " (foto ontbreekt)";
}

$("foto-kast").addEventListener("click", () => {
  bouwKastMenu();
  $("kast-status").textContent = "";
  $("kast-menu").hidden = !$("kast-menu").hidden;
});
$("foto-sluit").addEventListener("click", () => sluiten());

$("foto-hart").addEventListener("click", () => {
  if (reeks.length === 0) return;
  const slug = reeks[index].slug;
  if (likes.has(slug)) likes.delete(slug); else likes.add(slug);
  bewaarSet("kast-likes", likes);
  toonFoto();
});

$("nieuw-in-kast").addEventListener("click", () => {
  if (reeks.length === 0) return;
  toegevoegdSet.add(reeks[index].slug);
  bewaarSet("kast-toegevoegd", toegevoegdSet);
  hoofd = false;
  bouwReeks();
  if (reeks.length === 0) toonKastOverzicht("Nieuw is leeg.");
  else toonFoto();
});

function vraagWeg() {
  if (reeks.length === 0) return;
  const u = reeks[index];
  if (!window.confirm("Deze foto weg?")) return;
  wegSet.add(u.slug);
  bewaarSet("kast-weg", wegSet);
  if (u.cat === "eigen") {
    // Eigen foto echt verwijderen van dit toestel.
    eigenData.delete(u.slug);
    outfits = outfits.filter((o) => o.slug !== u.slug);
    idbVerwijder("eigen", u.slug).catch(() => {});
  }
  hoofd = false;
  bouwReeks();
  if (reeks.length === 0) toonKastOverzicht("Leeg.");
  else toonFoto();
}
$("foto-weg").addEventListener("click", vraagWeg);
$("nieuw-weg").addEventListener("click", vraagWeg);

// Slideshow
function stopSpeel() {
  speelt = false;
  if (speelTimer) { clearInterval(speelTimer); speelTimer = null; }
  $("foto-speel").textContent = "▶";
}
$("foto-speel").addEventListener("click", () => {
  if (speelt) { stopSpeel(); return; }
  speelt = true;
  $("foto-speel").textContent = "⏸";
  speelTimer = setInterval(() => stap(1), 4000);
});

// Knijpen (pinch zoom/pan), vegen en tikken links/rechts bladeren.
function pasZoomToe() {
  if (zoom <= 1) { zoom = 1; panX = 0; panY = 0; }
  $("beeld").style.transform =
    "translate(" + panX + "px," + panY + "px) scale(" + zoom + ")";
}
(function gebaren() {
  const vlak = $("beeld-vlak");
  const pointers = new Map();
  let startX = 0, startY = 0, verschoof = false;
  let knijpAfstand = 0, knijpZoom = 1, laatsteTik = 0;

  vlak.addEventListener("pointerdown", (ev) => {
    vlak.setPointerCapture(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size === 1) {
      startX = ev.clientX; startY = ev.clientY; verschoof = false;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      knijpAfstand = Math.hypot(a.x - b.x, a.y - b.y);
      knijpZoom = zoom;
      verschoof = true;
    }
  });
  vlak.addEventListener("pointermove", (ev) => {
    if (!pointers.has(ev.pointerId)) return;
    const vorige = pointers.get(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const afstand = Math.hypot(a.x - b.x, a.y - b.y);
      if (knijpAfstand > 0) {
        zoom = Math.max(1, Math.min(4, knijpZoom * afstand / knijpAfstand));
        pasZoomToe();
      }
      return;
    }
    if (Math.abs(ev.clientX - startX) > 24 ||
        Math.abs(ev.clientY - startY) > 24) {
      verschoof = true;
      if (zoom > 1) {
        panX += ev.clientX - vorige.x;
        panY += ev.clientY - vorige.y;
        pasZoomToe();
      }
    }
  });
  const los = (ev) => {
    const wasEen = pointers.size === 1;
    pointers.delete(ev.pointerId);
    if (!wasEen) return;
    const dx = ev.clientX - startX;
    if (zoom <= 1 && verschoof && Math.abs(dx) > 60) {
      stap(dx < 0 ? 1 : -1);
    } else if (!verschoof) {
      const nu = Date.now();
      if (nu - laatsteTik < 350 && zoom > 1) {
        zoom = 1; panX = 0; panY = 0; pasZoomToe();
        laatsteTik = 0;
        return;
      }
      laatsteTik = nu;
      if (zoom <= 1) {
        stap(ev.clientX > window.innerWidth / 2 ? 1 : -1);
      }
    }
  };
  vlak.addEventListener("pointerup", los);
  vlak.addEventListener("pointercancel", (ev) => {
    pointers.delete(ev.pointerId);
  });
})();

// --- Eigen foto toevoegen (versleuteld, alleen op dit toestel) ---
async function bewaarEigen(bytes, mime, naam) {
  const versleuteld = await Pakket.versleutelPakket(
    bytes, eigenKey || cryptoKey);
  const slug = "eigen-" + Date.now().toString(36) + "-" +
    Math.floor(Math.random() * 1e6).toString(36);
  const record = {
    data: versleuteld.buffer, mime: mime, naam: naam || "Eigen foto"
  };
  await idbSchrijf("eigen", slug, record);
  eigenData.set(slug, record);
  outfits.push({
    slug: slug, cat: "eigen", naam: record.naam,
    alleenFull: true, nieuw: false
  });
  return slug;
}

// Google Foto's opende niet (app meldt dit): eerlijke melding in
// het Kast-menu, geen lege lokale kiezer zonder uitleg.
window.kastKiezerMislukt = function () {
  toonKastOverzicht(
    "Google Foto's openen lukte niet. Er is niets toegevoegd.");
};
$("eigen-bestand").addEventListener("change", async (ev) => {
  const bestand = ev.target.files && ev.target.files[0];
  ev.target.value = "";
  if (!bestand) return;
  try {
    const bytes = new Uint8Array(await bestand.arrayBuffer());
    const naam = bestand.name.replace(/\.[^.]+$/, "") || "Eigen foto";
    await bewaarEigen(bytes, bestand.type || "image/jpeg", naam);
    toonKastOverzicht(
      "Toegevoegd bij Eigen. Alleen op dit toestel bewaard.");
  } catch (e) {
    toonKastOverzicht("Toevoegen lukte niet, probeer opnieuw.");
  }
});

// --- Web zoeken via de brug ---
$("zoek-terug").addEventListener("click", () => terugNaarFoto(true));

async function zoekWeb() {
  const tekst = $("zoek-tekst").value.trim();
  if (!tekst) return;
  if (!brug || typeof brug.zoekWeb !== "function") {
    $("zoek-status").textContent = "Zoeken kan hier niet.";
    return;
  }
  $("zoek-status").textContent = "Bezig met zoeken…";
  $("zoek-resultaten").innerHTML = "";
  const json = await brugAanroep((id) => brug.zoekWeb(tekst, id));
  let resultaten = null;
  try { resultaten = json ? JSON.parse(json) : null; } catch (e) { }
  // Brug levert {gelukt,tekst,bron,bronUrl}; toon tekst + bronknop.
  if (resultaten && !Array.isArray(resultaten)) {
    if (!resultaten.gelukt) {
      $("zoek-status").textContent = "Niets gevonden, probeer andere woorden.";
      return;
    }
    $("zoek-status").textContent = resultaten.tekst || "Gevonden";
    const vlak2 = $("zoek-resultaten");
    if (resultaten.bronUrl) {
      const b2 = document.createElement("button");
      b2.className = "treffer";
      const label2 = document.createElement("span");
      label2.textContent = "Foto van bron ophalen" +
        (resultaten.bron ? " (" + resultaten.bron + ")" : "");
      b2.appendChild(label2);
      const bronUrl = resultaten.bronUrl;
      b2.addEventListener("click", () =>
        openWebFoto({ url: bronUrl, titel: "Webfoto" }));
      vlak2.appendChild(b2);
    }
    return;
  }
  if (!Array.isArray(resultaten) || resultaten.length === 0) {
    $("zoek-status").textContent = "Niets gevonden, probeer andere woorden.";
    return;
  }
  $("zoek-status").textContent = resultaten.length + " gevonden";
  const vlak = $("zoek-resultaten");
  for (const treffer of resultaten) {
    const b = document.createElement("button");
    b.className = "treffer";
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    if (treffer.beeld) img.src = treffer.beeld;
    const label = document.createElement("span");
    label.textContent = treffer.titel || "Foto";
    b.appendChild(img);
    b.appendChild(label);
    b.addEventListener("click", () => openWebFoto(treffer));
    vlak.appendChild(b);
  }
}
$("zoek-knop").addEventListener("click", zoekWeb);
$("zoek-tekst").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") zoekWeb();
});

async function openWebFoto(treffer) {
  if (!brug || typeof brug.haalFotoOp !== "function") {
    $("zoek-status").textContent = "Foto ophalen kan hier niet.";
    return;
  }
  $("zoek-status").textContent = "Foto ophalen…";
  const doel = treffer.beeld || treffer.url;
  const b64 = await brugAanroep((id) => brug.haalFotoOp(doel, id));
  if (!b64) {
    $("zoek-status").textContent = "Foto ophalen lukte niet.";
    return;
  }
  const bytes = Pakket.base64NaarBytes(b64);
  const mime = Pakket.mimeVanNaam(doel || "");
  voorbeeldFoto = {
    bytes: bytes,
    mime: mime === "application/octet-stream" ? "image/jpeg" : mime,
    titel: treffer.titel || "Webfoto"
  };
  if (voorbeeldBlobUrl) URL.revokeObjectURL(voorbeeldBlobUrl);
  voorbeeldBlobUrl = URL.createObjectURL(
    new Blob([bytes], { type: voorbeeldFoto.mime }));
  $("voorbeeld-beeld").src = voorbeeldBlobUrl;
  $("voorbeeld-titel").textContent = voorbeeldFoto.titel;
  $("voorbeeld-status").textContent = "";
  toonScherm("voorbeeld");
}

function wisVoorbeeld() {
  voorbeeldFoto = null;
  if (voorbeeldBlobUrl) URL.revokeObjectURL(voorbeeldBlobUrl);
  voorbeeldBlobUrl = null;
  $("voorbeeld-beeld").src = "";
}
$("voorbeeld-weg").addEventListener("click", () => {
  wisVoorbeeld();
  toonScherm("zoek");
});
$("voorbeeld-in-kast").addEventListener("click", async () => {
  if (!voorbeeldFoto) return;
  try {
    await bewaarEigen(voorbeeldFoto.bytes, voorbeeldFoto.mime,
      voorbeeldFoto.titel);
    wisVoorbeeld();
    toonKastOverzicht(
      "Toegevoegd bij Eigen. Alleen op dit toestel bewaard.");
  } catch (e) {
    $("voorbeeld-status").textContent =
      "Bewaren lukte niet, probeer opnieuw.";
  }
});

// --- Typen via de brug (roze toetsenbord links boven het hartje) ---
// Geen aparte microfoonknop: inspreken kan via de microfoon in het
// Android-toetsenbord zelf zodra het typvenster open is.
let typBeurt = 0;
function openTypen() {
  stopSpeel();
  toonScherm("typ");
  // Meteen focussen in de tik, zodat het toetsenbord openkomt.
  $("typ-tekst").focus();
}
$("foto-toetsenbord").addEventListener("click", openTypen);
$("typ-terug").addEventListener("click", () => {
  $("typ-tekst").blur();
  toonScherm("foto");
});
$("typ-sluit").addEventListener("click", () => sluiten());
$("typ-verzend").addEventListener("click", async () => {
  const tekst = $("typ-tekst").value.trim();
  if (!tekst) {
    $("typ-status").textContent = "Typ eerst iets.";
    $("typ-tekst").focus();
    return;
  }
  const mijnBeurt = ++typBeurt;
  $("typ-status").textContent = "Momentje…";
  const uit = await krijgBrug().stuur("typ", tekst, {
    aan: "Fleur",
    onStatus: (t) => {
      if (mijnBeurt === typBeurt) $("typ-status").textContent = t;
    }
  });
  if (mijnBeurt !== typBeurt) return; // gesloten of nieuwere vraag
  if (uit.status === "klaar") {
    $("typ-status").textContent = "";
  verhaalBeurt++;
  verhaalStand = null;
  if (verhaalBlobUrl) URL.revokeObjectURL(verhaalBlobUrl);
  verhaalBlobUrl = null;
  $("verhaal-tekst").textContent = "";
  $("verhaal-keuzes").innerHTML = "";
  $("verhaal-eigen-tekst").value = "";
    $("typ-antwoord").textContent = uit.tekst;
    $("typ-tekst").value = "";
  } else if (uit.status !== "gewist") {
    $("typ-status").textContent = uit.tekst ||
      "Nog geen antwoord. Probeer het zo opnieuw.";
  }
});

// --- Verhaal + keuzes in vol venster, X rechtsboven terug naar kast ---
// Hoofdstukken komen via de brug; tijdens het lezen laden de
// voorladen-banen alvast elk keuzevervolg, zodat tikken meteen
// verdergaat. Af en toe een foto die Robert gelikt heeft, alleen
// uit de kast zelf. Eigen antwoord wint altijd.
let verhaalStand = null; // {tekst, keuzes, voorgeladen, hoofdstuk}
let verhaalBeurt = 0;
let verhaalBlobUrl = null;
const VERHAAL_INSTRUCTIE =
  "Interactief verhaal in de kast. Schrijf het volgende hoofdstuk " +
  "in lopende tekst, lang en warm, en eindig met 3 of 4 regels " +
  "KEUS: <keuze>, altijd met KEUS: Beide erbij. Alleen verhaal " +
  "en keuzes, geen uitleg eromheen.";

async function toonVerhaalFoto(hoofdstuk) {
  const beeld = $("verhaal-beeld");
  if (verhaalBlobUrl) URL.revokeObjectURL(verhaalBlobUrl);
  verhaalBlobUrl = null;
  beeld.style.display = "none";
  beeld.src = "";
  // Af en toe: hoofdstuk 1 en daarna elke derde, alleen gelikt.
  if (hoofdstuk % 3 !== 1) return;
  const gelikt = outfits.filter((u) => likes.has(u.slug));
  if (!gelikt.length) return;
  const u = gelikt[(hoofdstuk - 1) / 3 % gelikt.length | 0];
  try {
    verhaalBlobUrl = await fotoBlobUrl(u);
  } catch (e) { verhaalBlobUrl = null; }
  if (verhaalBlobUrl) {
    beeld.src = verhaalBlobUrl;
    beeld.style.display = "block";
  }
}

function toonVerhaal(stand) {
  $("verhaal-tekst").textContent = stand.tekst;
  $("verhaal-status").textContent = "";
  const vlak = $("verhaal-keuzes");
  vlak.innerHTML = "";
  for (const keuze of stand.keuzes) {
    const b = document.createElement("button");
    b.className = "knop-roze";
    b.textContent = keuze;
    b.addEventListener("click", () => kiesVerhaal(keuze));
    vlak.appendChild(b);
  }
  toonVerhaalFoto(stand.hoofdstuk);
  // Voorladen tijdens het lezen: elke keuze een eigen baan.
  stand.voorgeladen = krijgBrug().voorladen(
    stand.keuzes,
    VERHAAL_INSTRUCTIE + "\nVerhaal tot nu toe:\n" + stand.tekst,
    { aan: "Fleur" });
}

async function vraagHoofdstuk(belofteOfTekst) {
  const mijnBeurt = ++verhaalBeurt;
  $("verhaal-status").textContent = "Momentje…";
  $("verhaal-keuzes").innerHTML = "";
  const uit = typeof belofteOfTekst === "string"
    ? await krijgBrug().stuur("verhaal", belofteOfTekst,
        { aan: "Fleur",
          onStatus: (t) => {
            if (mijnBeurt === verhaalBeurt) {
              $("verhaal-status").textContent = t;
            }
          } })
    : await belofteOfTekst;
  if (mijnBeurt !== verhaalBeurt) return;
  if (uit.status === "klaar") {
    const deel = Pakket.parseVerhaal(uit.tekst);
    verhaalStand = {
      tekst: deel.verhaal, keuzes: deel.keuzes,
      hoofdstuk: (verhaalStand ? verhaalStand.hoofdstuk : 0) + 1,
      voorgeladen: []
    };
    toonVerhaal(verhaalStand);
  } else if (uit.status !== "gewist") {
    $("verhaal-status").textContent = uit.tekst ||
      "Nog geen antwoord. Probeer het zo opnieuw.";
    if (verhaalStand) toonVerhaal(verhaalStand);
  }
}

function kiesVerhaal(keuze) {
  const voor = verhaalStand && verhaalStand.voorgeladen
    .find((v) => v.keuze === keuze);
  if (voor) { vraagHoofdstuk(voor.belofte); return; }
  vraagHoofdstuk(VERHAAL_INSTRUCTIE +
    "\nVerhaal tot nu toe:\n" +
    (verhaalStand ? verhaalStand.tekst : "") +
    "\nKeuze: " + keuze);
}

function openVerhaal() {
  stopSpeel();
  toonScherm("verhaal");
  if (verhaalStand) { toonVerhaal(verhaalStand); return; }
  $("verhaal-tekst").textContent = "";
  vraagHoofdstuk(VERHAAL_INSTRUCTIE +
    "\nBegin een nieuw verhaal.");
}
// X rechtsboven: terug naar het scherm met de kast, niet sluiten.
$("verhaal-x").addEventListener("click", () => {
  verhaalBeurt++;
  terugNaarFoto(false);
});
$("verhaal-eigen-knop").addEventListener("click", () => {
  const eigen = $("verhaal-eigen-tekst").value.trim();
  if (!eigen) return;
  $("verhaal-eigen-tekst").value = "";
  kiesVerhaal(eigen);
});

// --- Sluiten: geheugen/blob-URLs wissen en terug via de brug ---
function sluiten() {
  meldScreenshot(false);
  stopSpeel();
  typBeurt++;
  if (brugBanen) brugBanen.wis();
  $("typ-tekst").value = "";
  $("typ-antwoord").textContent = "";
  $("typ-status").textContent = "";
  verhaalBeurt++;
  verhaalStand = null;
  if (verhaalBlobUrl) URL.revokeObjectURL(verhaalBlobUrl);
  verhaalBlobUrl = null;
  $("verhaal-tekst").textContent = "";
  $("verhaal-keuzes").innerHTML = "";
  $("verhaal-eigen-tekst").value = "";
  wisVoorbeeld();
  if (huidigeBlobUrl) URL.revokeObjectURL(huidigeBlobUrl);
  huidigeBlobUrl = null;
  $("beeld").src = "";
  outfits = [];
  entries = new Map();
  eigenData = new Map();
  reeks = [];
  cryptoKey = null;
  eigenKey = null;
  if (brug && typeof brug.sluiten === "function") {
    toonZelftest();
    try { brug.sluiten(); } catch (e) { /* zelftest blijft staan */ }
  } else {
    // Browser: terug naar het gewone blauwe scherm, code opnieuw
    // nodig om weer te openen.
    toonScherm("blauw");
  }
}

// --- Code in de browser, zoals in de app ---
// Eerste keer: code instellen en herhalen. Daarna: code invoeren.
// Alleen salt + hash blijven op dit toestel; de code zelf en de
// afgeleide sleutel staan alleen in het geheugen. Verkeerde code
// toont alleen de saaie zelftestuitslag, geen hint.
function codeEersteKeer() {
  try { return !localStorage.getItem("rr-code-hash"); }
  catch (e) { return true; }
}
function toonCodeScherm() {
  const eerste = codeEersteKeer();
  $("code-uitleg").textContent =
    eerste ? "Stel je code in" : "Voer je code in";
  $("code-herhaal").hidden = !eerste;
  $("code-veld").value = "";
  $("code-herhaal").value = "";
  toonScherm("code");
  $("code-veld").focus();
}
$("blauw-zelftest").addEventListener("click", toonCodeScherm);

function nieuweSalt() {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  return salt;
}
async function openMetCode(code) {
  // Eigen sleutel uit de code, eigen salt op het toestel.
  let eigenSalt = null;
  try {
    const bewaard = localStorage.getItem("rr-eigen-salt");
    if (bewaard) eigenSalt = Pakket.base64NaarBytes(bewaard);
  } catch (e) { eigenSalt = null; }
  if (!eigenSalt || eigenSalt.length !== 16) {
    eigenSalt = nieuweSalt();
    try {
      localStorage.setItem("rr-eigen-salt",
        Pakket.bytesNaarBase64(eigenSalt));
    } catch (e) { /* sleutel blijft dan alleen deze sessie */ }
  }
  eigenKey = await Pakket.codeSleutel(code, eigenSalt);
  startKast();
}
$("code-open").addEventListener("click", async () => {
  const code = Pakket.normaliseerCode($("code-veld").value);
  $("code-veld").value = "";
  if (codeEersteKeer()) {
    const herhaal = Pakket.normaliseerCode($("code-herhaal").value);
    $("code-herhaal").value = "";
    if (code.length < 4 || code !== herhaal) {
      toonZelftest();
      return;
    }
    const salt = nieuweSalt();
    const hash = await Pakket.codeHash(code, salt);
    try {
      localStorage.setItem("rr-code-salt",
        Pakket.bytesNaarBase64(salt));
      localStorage.setItem("rr-code-hash",
        Pakket.bytesNaarBase64(hash));
    } catch (e) { /* code blijft dan alleen deze sessie */ }
    openMetCode(code);
    return;
  }
  let klopt = false;
  try {
    const salt = Pakket.base64NaarBytes(
      localStorage.getItem("rr-code-salt") || "");
    const verwacht = Pakket.base64NaarBytes(
      localStorage.getItem("rr-code-hash") || "");
    klopt = Pakket.gelijkeBytes(
      verwacht, await Pakket.codeHash(code, salt));
  } catch (e) { klopt = false; }
  if (!klopt) {
    toonZelftest();
    return;
  }
  openMetCode(code);
});
for (const veldId of ["code-veld", "code-herhaal"]) {
  $(veldId).addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") $("code-open").click();
  });
}

// --- Start ---
document.querySelectorAll(".versie-tekst").forEach((el) => {
  el.textContent = CONFIG.versie;
});
if (brug) {
  startKast();
} else {
  // Browser: beginscherm-icoon en snelle updates via de service
  // worker; nieuwe versie laadt echt, geen oude cache.
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js",
      { updateViaCache: "none" }).catch(() => {});
  }
  toonCodeScherm();
}
