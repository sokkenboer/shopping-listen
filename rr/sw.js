"use strict";
/* RR webapp v1.6: nieuwe versie echt laden, geen oude cache.
   Codebestanden altijd vers van het net, cache alleen als
   offline-vangnet. Pakketten, bus en andere adressen nooit
   in deze cache. */
var CACHE = "rr-web-v1.6";
var KERN = ["./", "./index.html", "./app.js", "./pakket.js",
  "./manifest.webmanifest", "./icon.svg"];
function versAdres(url) {
  var u = new URL(url, self.location.href);
  u.searchParams.set("_rr",
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 7));
  return u.href;
}
self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(KERN.map(function (u) {
      return fetch(versAdres(u), { cache: "no-store" })
        .then(function (r) { if (r && r.ok) return c.put(u, r); })
        .catch(function () {});
    }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) {
      return k !== CACHE;
    }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== "GET" ||
      url.origin !== self.location.origin) return;
  e.respondWith(fetch(versAdres(e.request.url),
    { cache: "no-store" }).then(function (r) {
      if (r && r.ok) {
        var kopie = r.clone();
        caches.open(CACHE).then(function (c) {
          c.put(e.request, kopie);
        });
      }
      return r;
    }).catch(function () {
      return caches.match(e.request, { ignoreSearch: true })
        .then(function (hit) {
          return hit || caches.match("./index.html");
        });
    }));
});
