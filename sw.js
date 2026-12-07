const CACHE_VERSION = "cipian-shell-v0.9.0";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./learning-sync-core.js",
  "./learning-sync-client.js",
  "./manifest.webmanifest",
  "./assets/icon.svg",
  "./assets/icon-180.png",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./version.json",
  "./release.json",
];

const CONTENT_MANIFEST = "./content/manifest.json";
const OPTIONAL_SHELL = [
  "./vocab/manifest.json",
  "./vocab/catalog.json",
  "./vocab/zhongkao/index.html",
  "./vocab/gaokao/index.html",
  "./vocab/cet4/index.html",
  "./vocab/cet6/index.html",
  "./reading/index.html",
  "./reading/reader.html",
  "./reading/pack.js",
  "./reading/index.js",
  "./reading/reader.js",
  "./reading/styles.css",
  "./reading/packs/config.json",
  "./reading/packs/synthetic/manifest.json",
];

function absoluteUrl(relative) {
  return new URL(relative, self.registration.scope).href;
}

async function cacheLatestContent(cache) {
  try {
    const manifestUrl = absoluteUrl(CONTENT_MANIFEST);
    const response = await fetch(manifestUrl, { cache: "reload" });
    if (!response.ok) return;
    await cache.put(manifestUrl, response.clone());
    const manifest = await response.json();
    const latest = Array.isArray(manifest.packs) ? manifest.packs[0] : null;
    if (!latest?.readerUrl) return;
    const readerUrl = new URL(latest.readerUrl, manifestUrl).href;
    const packManifestUrl = new URL("./manifest.json", readerUrl).href;
    await cache.addAll([readerUrl, packManifestUrl]);
  } catch {
    /* The app remains usable if the first content prefetch is unavailable. */
  }
}

async function cacheOptionalShell(cache) {
  await Promise.allSettled(
    OPTIONAL_SHELL.map(async (relative) => {
      const url = absoluteUrl(relative);
      const response = await fetch(url, { cache: "reload" });
      if (response.ok) await cache.put(url, response);
    })
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    await cache.addAll(SHELL);
    await Promise.allSettled([
      cacheOptionalShell(cache),
      cacheLatestContent(cache),
    ]);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isManifest = url.pathname.endsWith("/content/manifest.json")
    || url.pathname.endsWith("/manifest.json");
  if (isManifest) {
    const canonicalUrl = `${url.origin}${url.pathname}`;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => Promise.all([
              cache.put(request, copy),
              cache.put(canonicalUrl, response.clone()),
            ]));
          }
          return response;
        })
        .catch(() => caches.match(request).then((hit) => hit || caches.match(canonicalUrl)))
    );
    return;
  }

  if (url.pathname.endsWith("/vocab/catalog.json")) {
    const canonicalUrl = `${url.origin}${url.pathname}`;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(canonicalUrl, copy));
          }
          return response;
        })
        .catch(() => caches.match(canonicalUrl))
    );
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const canonical = new URL(request.url);
        canonical.search = "";
        const cached =
          (await caches.match(request)) ||
          (await caches.match(canonical.href));
        const network = fetch(request)
          .then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
            }
            return response;
          })
          .catch(() => cached || Response.error());
        return cached || network;
      })()
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
