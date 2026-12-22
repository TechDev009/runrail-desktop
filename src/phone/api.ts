/**
 * How the phone page reaches Runrail on the Mac: endpoints on the page's own
 * origin when served as a PWA through `tailscale serve`, or against a saved
 * server base URL when running inside the Tauri 2 mobile shell. The phone's
 * token lives in this browser's storage only, and goes in a header, never in an address.
 */

export class PhoneApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface PhoneEvent {
  readonly id?: string
  readonly event: string
  readonly data: string
}

export interface PhoneTransport {
  pair(code: string, name: string): Promise<string>
  call<T>(token: string, method: string, params?: Record<string, unknown>): Promise<T>
  /** A thread through its read-only link; the link's secret is all it takes. */
  share<T>(token: string): Promise<T>
  /** Optional SSE subscription (header-authenticated, never query-string tokens). */
  subscribe?(token: string, handlers: {
    readonly onEvent: (event: PhoneEvent) => void
    readonly onState?: (connected: boolean) => void
    readonly signal: AbortSignal
  }): Promise<boolean>
}

/** "Mac", or "computer" when a Linux or Windows host serves this page and marks its root so. */
export const COMPUTER = typeof document !== "undefined" && (document.documentElement.dataset.host === "linux" || document.documentElement.dataset.host === "windows") ? "computer" : "Mac"

const UNREACHABLE = `Runrail on your ${COMPUTER} is not answering. Check that it is open and that this phone is on your tailnet.`
const TOKEN_KEY = "runrail.phone.token"
const SERVER_KEY = "runrail.phone.server"

export function isNativeShell(): boolean {
  if (typeof window === "undefined") return false
  return "__TAURI_INTERNALS__" in window || /^tauri:|^asset:/i.test(window.location.protocol) || window.location.hostname === "tauri.localhost"
}

/** Normalizes a server origin for the native mobile shell (`https://host.ts.net`, or loopback `http://`). */
export function normalizeServerUrl(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/\/+$/, "")
  if (trimmed.length === 0) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") return undefined
  const isHttps = parsed.protocol === "https:"
  const isLocalHttp = parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1")
  if (!isHttps && !isLocalHttp) return undefined
  return parsed.origin + (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, ""))
}

export function savedServerUrl(): string | undefined {
  try {
    const raw = localStorage.getItem(SERVER_KEY)
    return raw === null ? undefined : normalizeServerUrl(raw)
  } catch {
    return undefined
  }
}

export function saveServerUrl(url: string | undefined): void {
  try {
    if (url === undefined) localStorage.removeItem(SERVER_KEY)
    else localStorage.setItem(SERVER_KEY, url)
  } catch {
    // Private mode or restricted storage.
  }
}

export function apiUrl(path: string): string {
  if (!isNativeShell()) return path
  const base = savedServerUrl()
  return base === undefined ? path : `${base}${path}`
}

async function post(path: string, body: unknown, token?: string): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(apiUrl(path), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "omit",
    })
  } catch {
    throw new PhoneApiError("PHONE_UNREACHABLE", UNREACHABLE)
  }
  const answer: unknown = await response.json().catch(() => undefined)
  if (response.ok && typeof answer === "object" && answer !== null) return answer
  const error = typeof answer === "object" && answer !== null && "error" in answer ? (answer.error as { code?: unknown; message?: unknown }) : undefined
  // Tailscale answers 502 when nothing listens on the Mac: the app is closed or phone access is off.
  if (error === undefined) throw new PhoneApiError("PHONE_UNREACHABLE", UNREACHABLE)
  throw new PhoneApiError(typeof error.code === "string" ? error.code : "PHONE_FAILED", typeof error.message === "string" ? error.message : "That did not work.")
}

async function readSseStream(
  response: Response,
  onEvent: (event: PhoneEvent) => void,
  onId: (id: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const reader = response.body?.getReader()
  if (reader === undefined) return
  const decoder = new TextDecoder()
  let buffer = ""
  let currentId: string | undefined
  let currentEvent = "message"
  let currentData: string[] = []

  const flush = (): void => {
    if (currentData.length === 0) {
      currentEvent = "message"
      return
    }
    const event: PhoneEvent = {
      ...(currentId === undefined ? {} : { id: currentId }),
      event: currentEvent,
      data: currentData.join("\n"),
    }
    if (currentId !== undefined) onId(currentId)
    onEvent(event)
    currentEvent = "message"
    currentData = []
  }

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        if (line.length === 0) {
          flush()
        } else if (line.startsWith(":")) {
          // Heartbeat comment.
        } else if (line.startsWith("id:")) {
          currentId = line.slice(3).trim()
        } else if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim() || "message"
        } else if (line.startsWith("data:")) {
          currentData.push(line.slice(5).trimStart())
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export const httpTransport: PhoneTransport = {
  async pair(code, name) {
    const answer = (await post("/api/pair", { code, name })) as { token?: unknown }
    if (typeof answer.token !== "string") throw new PhoneApiError("PHONE_FAILED", "The pairing answer was not understood.")
    return answer.token
  },
  async call<T>(token: string, method: string, params: Record<string, unknown> = {}) {
    const answer = (await post("/api/call", { method, params }, token)) as { result?: unknown }
    return answer.result as T
  },
  async share<T>(token: string) {
    const answer = (await post("/api/share", { token })) as { result?: unknown }
    return answer.result as T
  },
  async subscribe(token, { onEvent, onState, signal }) {
    let lastId: string | undefined
    let attempt = 0
    while (!signal.aborted) {
      try {
        const response = await fetch(apiUrl("/api/events"), {
          method: "GET",
          headers: {
            Accept: "text/event-stream",
            Authorization: `Bearer ${token}`,
            ...(lastId === undefined ? {} : { "Last-Event-ID": lastId }),
          },
          cache: "no-store",
          credentials: "omit",
          signal,
        })
        // Older host without SSE endpoint: let the client stay on adaptive polling.
        if (response.status === 404 || response.status === 405) return false
        if (response.status === 401) {
          onState?.(false)
          return false
        }
        if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) {
          onState?.(false)
        } else {
          attempt = 0
          onState?.(true)
          await readSseStream(response, onEvent, (id) => { lastId = id }, signal)
          onState?.(false)
        }
      } catch {
        onState?.(false)
        if (signal.aborted) return true
      }
      attempt += 1
      const baseMs = Math.min(30_000, 1_000 * 2 ** Math.min(attempt - 1, 5))
      const jitter = Math.floor(Math.random() * 500)
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, baseMs + jitter)
        signal.addEventListener("abort", () => {
          window.clearTimeout(timer)
          resolve()
        }, { once: true })
      })
    }
    return true
  },
}

export function savedToken(): string | undefined {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? undefined
  } catch {
    return undefined
  }
}

export function saveToken(token: string | undefined): void {
  try {
    if (token === undefined) localStorage.removeItem(TOKEN_KEY)
    else localStorage.setItem(TOKEN_KEY, token)
  } catch {
    // A private window keeps nothing; the phone pairs again next time.
  }
}
