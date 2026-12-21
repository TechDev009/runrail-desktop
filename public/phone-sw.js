// The phone page's service worker:
// 1. Shows Runrail's VAPID-encrypted push notifications and opens the matching thread on tap.
// 2. Caches the immutable app shell (HTML, hashed JS/CSS, icons, manifest) for offline opens.
// 3. NEVER caches /api/* requests or bearer-authenticated responses.

const SHELL_CACHE = "runrail-phone-shell-v1"
const PRECACHE_URLS = ["/", "/phone-manifest.json", "/phone-icon-256.png", "/phone-icon-512.png"]

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("runrail-phone-") && key !== SHELL_CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener("fetch", (event) => {
  const { request } = event
  if (request.method !== "GET") return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  // Never cache API calls, share data, or SSE streams.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/s/")) return

  // Network-first for HTML navigations with cached shell fallback.
  if (request.mode === "navigate" || request.headers.get("accept")?.includes("text/html")) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone()
            void caches.open(SHELL_CACHE).then((cache) => cache.put("/", copy))
          }
          return response
        })
        .catch(() => caches.match("/").then((cached) => cached ?? Response.error())),
    )
    return
  }

  // Stale-while-revalidate for static assets (JS, CSS, icons, manifest).
  if (url.pathname.startsWith("/assets/") || url.pathname.endsWith(".png") || url.pathname.endsWith(".json") || url.pathname.endsWith(".svg")) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(request)
        const network = fetch(request)
          .then((response) => {
            if (response.ok) void cache.put(request, response.clone())
            return response
          })
          .catch(() => undefined)
        return cached ?? (await network) ?? Response.error()
      }),
    )
  }
})

self.addEventListener("push", (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  const title = typeof data.title === "string" ? data.title : "Runrail"
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/"
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "",
      ...(typeof data.tag === "string" ? { tag: data.tag } : {}),
      icon: "/phone-icon-256.png",
      data: { url },
    }),
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.url ?? "/", self.location.origin).href
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
      const open = windows.find((client) => "focus" in client)
      if (open !== undefined) {
        await open.navigate(url).catch(() => undefined)
        return open.focus()
      }
      return self.clients.openWindow(url)
    })(),
  )
})
