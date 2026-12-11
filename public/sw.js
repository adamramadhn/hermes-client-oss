/* Hermes Client service worker — network-first, never touches /api. */
const CACHE_NAME = "hermes-runtime-v4";
/* Standalone maintenance page (src/app/maintenance/route.ts): inline CSS/SVG/JS,
   no other assets, so the cached copy alone is enough to render it. */
const MAINTENANCE_URL = "/maintenance";

self.addEventListener("install", (event) => {
  self.skipWaiting();
  // Best-effort: an Access redirect / outage during install must not block the
  // new worker; handleNavigation re-tries the precache on the next healthy page.
  event.waitUntil(cacheMaintenance());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

/** Same-origin, final (non-redirected) 200 — anything else is never cached. */
function isCacheableOk(response) {
  return Boolean(
    response && response.status === 200 && !response.redirected && response.type === "basic"
  );
}

/** Fetch + store the maintenance page; swallows every failure. */
async function cacheMaintenance() {
  try {
    const response = await fetch(MAINTENANCE_URL, { cache: "no-store", credentials: "same-origin" });
    const contentType = response.headers.get("content-type") ?? "";
    if (isCacheableOk(response) && contentType.includes("text/html")) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(MAINTENANCE_URL, response);
    }
  } catch {
    // Offline / origin down — the next healthy navigation tries again.
  }
}

async function ensureMaintenanceCached() {
  const cache = await caches.open(CACHE_NAME);
  if (!(await cache.match(MAINTENANCE_URL))) await cacheMaintenance();
}

/* Last-resort page (Indonesian) when even the maintenance page isn't cached. */
const OFFLINE_HTML =
  "<!doctype html><html lang=\"id\"><head><meta charset=\"utf-8\">" +
  "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
  "<title>Hermes — tidak terjangkau</title><style>body{margin:0;min-height:100vh;display:flex;" +
  "align-items:center;justify-content:center;background:#0a0a0b;color:#f4f4f5;" +
  "font-family:system-ui,sans-serif}main{text-align:center;padding:2rem}" +
  "h1{font-size:1rem;margin:0 0 .5rem}p{font-size:.85rem;color:#a1a1aa;margin:0 0 1rem}" +
  "button{min-height:44px;padding:0 20px;border:0;background:#ff7a1a;color:#1a0d03;" +
  "font:inherit;font-weight:600}</style>" +
  "</head><body><main><h1>Hermes tidak bisa dijangkau</h1>" +
  "<p>Server bermasalah atau Anda sedang luring.</p>" +
  "<button onclick=\"location.reload()\">Coba lagi</button></main></body></html>";

/* Navigasi dijawab 401 (middleware MG: sesi Access tidak sah/kedaluwarsa). Tidak pernah dari cache,
   tidak pernah disimpan; tombol = navigasi penuh ke "/" agar edge Access menampilkan login. */
const SESI_HABIS_HTML =
  "<!doctype html><html lang=\"id\"><head><meta charset=\"utf-8\">" +
  "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
  "<title>Hermes — sesi login habis</title><style>body{margin:0;min-height:100vh;display:flex;" +
  "align-items:center;justify-content:center;background:#0a0a0b;color:#f4f4f5;" +
  "font-family:system-ui,sans-serif}main{text-align:center;padding:2rem}" +
  "h1{font-size:1rem;margin:0 0 .5rem}p{font-size:.85rem;color:#a1a1aa;margin:0 0 1rem}" +
  "button{min-height:44px;padding:0 20px;border:0;background:#ff7a1a;color:#1a0d03;" +
  "font:inherit;font-weight:600}</style>" +
  "</head><body><main><h1>Sesi login habis — muat ulang untuk masuk lagi</h1>" +
  "<p>Bukan gangguan server: login Cloudflare Access sudah kedaluwarsa.</p>" +
  "<button onclick=\"location.assign('/')\">Muat ulang</button></main></body></html>";

function sesiHabisResponse() {
  return new Response(SESI_HABIS_HTML, {
    status: 401,
    statusText: "Unauthorized",
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;

  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // /api/* (JSON + SSE) passes through untouched — never intercepted, never
  // cached. A stale cached API response or the Access login HTML here is
  // exactly the "installed app glitches invisibly" failure mode.
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(event));
    return;
  }

  event.respondWith(handleStatic(request));
});

/**
 * Network-first. 5xx (Cloudflare 502/503/504/52x while the origin is down, or a
 * crashed server render) → the cached maintenance page, served AT THE ORIGINAL
 * URL so its retry/reload lands straight back on the requested page; the 5xx
 * itself is never cached. Network failure (offline) → cached "/" shell, then
 * the maintenance page (offline copy), then the inline last resort.
 */
async function handleNavigation(event) {
  const { request } = event;
  let response;
  try {
    response = await fetch(request);
  } catch {
    const cached =
      (await caches.match("/", { ignoreSearch: true })) ??
      (await caches.match(request, { ignoreSearch: true }));
    return cached ?? maintenanceResponse();
  }

  if (response.status >= 500) return maintenanceResponse();
  // 401 akses: tampilkan "sesi login habis", JANGAN shell dari cache (tampak seperti gangguan) dan
  // jangan simpan apa pun. Redirect edge ke login Access (opaqueredirect) diteruskan apa adanya di bawah.
  if (response.status === 401) return sesiHabisResponse();

  // A redirect here is the Cloudflare Access login — never cache that.
  if (isCacheableOk(response)) {
    if (new URL(request.url).pathname === "/") {
      const cache = await caches.open(CACHE_NAME);
      cache.put("/", response.clone());
    }
    // Origin is healthy: make sure the maintenance page is ready for next time.
    event.waitUntil(ensureMaintenanceCached());
  }
  return response;
}

/** Network-first for static same-origin assets, cache on fallback. */
async function handleStatic(request) {
  try {
    const response = await fetch(request);
    const contentType = response.headers.get("content-type") ?? "";
    const cacheable = isCacheableOk(response) && !contentType.includes("text/html");
    if (cacheable) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match(request, { ignoreSearch: true });
    return cached ?? Response.error();
  }
}

/** Cached maintenance page (status 503, never stored), else the inline fallback. */
async function maintenanceResponse() {
  const cached = await caches.match(MAINTENANCE_URL);
  return new Response(cached ? cached.body : OFFLINE_HTML, {
    status: 503,
    statusText: "Service Unavailable",
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/* ---------------- Web Push ---------------- */

// ntfy-style tag names → a leading emoji in the title.
const TAG_EMOJI = { warning: "⚠️", white_check_mark: "✅", bell: "🔔" };

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { message: event.data ? event.data.text() : "" };
  }
  const tags = Array.isArray(data.tags) ? data.tags : [];
  const emoji = tags.map((tag) => TAG_EMOJI[tag]).filter(Boolean).join(" ");
  const title = [emoji, data.title || "Hermes"].filter(Boolean).join(" ");
  const priority = Number(data.priority) || 3;
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  // Explicit tag (ledger approvals: one per APR) only when it is a short safe
  // token; anything else keeps the legacy behaviour of tagging by url.
  const tag = typeof data.tag === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(data.tag) ? data.tag : url;

  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.message || "",
      icon: "/icons/icon-v2-192.png",
      badge: "/icons/icon-v2-192.png",
      tag,
      renotify: true,
      requireInteraction: priority >= 4,
      data: { url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const sameOrigin = windows.filter((client) => new URL(client.url).origin === self.location.origin);
      const target = new URL(url, self.location.origin).pathname;
      // Already on that session: just bring it forward — a re-navigation would
      // reload the chat (and drop a half-typed draft) for nothing.
      const there = sameOrigin.find((client) => new URL(client.url).pathname === target);
      if (there) {
        await there.focus();
        return;
      }
      const existing = sameOrigin.find((client) => client.focused) || sameOrigin[0];
      if (existing) {
        await existing.focus();
        // Take the open app to the session the notification is about.
        if (url !== "/" && "navigate" in existing) {
          try {
            await existing.navigate(url);
          } catch {
            // Navigation is best-effort; focus already happened.
          }
        }
        return;
      }
      await self.clients.openWindow(url);
    })()
  );
});
