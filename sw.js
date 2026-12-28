// Offline app shell, plus the COOP / COEP headers WebAssembly threads need on a static host.
// Change VERSION after editing any file of the app.
const VERSION = "avanevis-app-v1";
const SHELL = ["./", "index.html", "style.css", "app.js", "models.js", "asr-worker.js", "lid-worker.js", "helper-worker.js", "mic-worklet.js",
  "manifest.webmanifest", "vazirmatn.woff2", "icon-192.png", "icon-512.png", "tinyasr.wasm", "tinyasr-mt.wasm", "tinyasr-relaxed.wasm",
  "tinyasr-mt-relaxed.wasm", "silero_vad.onnx.gz", "tinypar.tpar.gz", "tinylid.bin.gz"];
self.addEventListener("install", ev => ev.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", ev => ev.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => k.startsWith("avanevis-app-") && k !== VERSION).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
function isolate(res) {
  if (res.status === 0) return res;
  const h = new Headers(res.headers);
  h.set("Cross-Origin-Opener-Policy", "same-origin");
  h.set("Cross-Origin-Embedder-Policy", "require-corp");
  h.set("Cross-Origin-Resource-Policy", "cross-origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
self.addEventListener("fetch", ev => {
  const r = ev.request, url = new URL(r.url);
  // speech models (other sites, or models/) are cached by the app itself
  if (r.method !== "GET" || url.origin !== location.origin || url.pathname.includes("/models/")) return;
  ev.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(r, { ignoreSearch: true });
    return isolate(hit || await fetch(r));
  })());
});
