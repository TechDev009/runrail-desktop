import { renderHtml, renderTokens } from "./highlightEngine"

/** Highlighting off the window's thread: Shiki's regexes are slow enough in WebKit to drop frames. */

interface Request {
  readonly id: number
  readonly kind: "html" | "tokens"
  readonly code: string
  readonly lang: string
}

self.onmessage = (event: MessageEvent<Request>) => {
  // A dedicated worker only hears its creator, with an empty origin; anything else is not ours.
  if (event.origin !== "" && event.origin !== self.location.origin) return
  const { id, kind, code, lang } = event.data
  if (typeof id !== "number" || (kind !== "html" && kind !== "tokens") || typeof code !== "string" || typeof lang !== "string") return
  const work = kind === "html" ? renderHtml(code, lang) : renderTokens(code, lang)
  work.then(
    (result) => self.postMessage({ id, result }),
    () => self.postMessage({ id }),
  )
}
