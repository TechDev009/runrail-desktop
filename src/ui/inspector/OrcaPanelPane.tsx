import { RefreshCw } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { projectRpc } from "../../app/engines"
import { toast, useApp } from "../../app/store"
import { toHostError } from "../../host"
import { OrcaPanelLoadResultSchema, parseOr, type OrcaPanelLoadResult } from "../../protocol/schemas"
import { Button, EmptyState, Spinner } from "../common"
import { useThread } from "../hooks"

export interface OrcaPanelBootstrap {
  readonly pluginId: string
  readonly panelId: string
  readonly token: string
  readonly settings: Readonly<Record<string, boolean | string | number>>
  readonly themeVars: Readonly<Record<string, string>>
}

const ORCA_CSS_VAR_MAP: readonly (readonly [string, string, string])[] = [
  ["--orca-background", "--bg", "Canvas"],
  ["--orca-surface", "--surface", "Canvas"],
  ["--orca-foreground", "--fg", "CanvasText"],
  ["--orca-muted", "--fg-muted", "GrayText"],
  ["--orca-accent", "--accent", "Highlight"],
  ["--orca-border", "--border", "GrayText"],
  ["--orca-font-sans", "--font-sans", "system-ui, sans-serif"],
  ["--orca-font-mono", "--font-mono", "ui-monospace, monospace"],
]

export function readOrcaThemeVars(): Record<string, string> {
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") {
    return Object.fromEntries(ORCA_CSS_VAR_MAP.map(([orcaVar, , fallback]) => [orcaVar, fallback]))
  }
  const styles = getComputedStyle(document.documentElement)
  const vars: Record<string, string> = {}
  for (const [orcaVar, runrailVar, fallback] of ORCA_CSS_VAR_MAP) {
    const val = styles.getPropertyValue(runrailVar).trim()
    vars[orcaVar] = val.length > 0 ? val : fallback
  }
  return vars
}

function escapeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}

/** Inject the Tier 2 `window.orca` postMessage shim and `--orca-*` CSS variables into panel HTML. */
export function buildOrcaPanelSrcDoc(html: string, bootstrap: OrcaPanelBootstrap): string {
  const payload = escapeInlineJson(bootstrap)
  const shim = `<script>(function(){
const B=${payload};
const root=document.documentElement;
function applyVars(v){if(!v||typeof v!=="object")return;for(const k of Object.keys(v)){if(k.startsWith("--orca-"))root.style.setProperty(k,String(v[k]));}}
applyVars(B.themeVars);
let seq=0;
const pending=new Map();
const listeners=new Map();
window.addEventListener("message",function(ev){
  const d=ev.data;
  if(!d||typeof d!=="object"||d.token!==B.token)return;
  if(d.type==="orca:host:response"&&typeof d.requestId==="string"){
    const entry=pending.get(d.requestId);
    if(!entry)return;
    pending.delete(d.requestId);
    if(d.ok)entry.resolve(d.result);
    else entry.reject(new Error(String(d.error||"Orca host call failed")));
  }else if(d.type==="orca:theme"&&d.vars){
    applyVars(d.vars);
    const set=listeners.get("theme");
    if(set)set.forEach(function(fn){try{fn(d.vars);}catch(_){}});
  }else if(d.type==="orca:event"&&typeof d.event==="string"){
    const set=listeners.get(d.event);
    if(set)set.forEach(function(fn){try{fn(d.payload);}catch(_){}});
  }
});
const host={
  call:function(method,params){
    return new Promise(function(resolve,reject){
      const requestId="req-"+(++seq);
      pending.set(requestId,{resolve:resolve,reject:reject});
      window.parent.postMessage({type:"orca:host:call",token:B.token,requestId:requestId,method:String(method),params:params&&typeof params==="object"?params:{}},"*");
    });
  }
};
const settings={
  get:function(key){return Object.prototype.hasOwnProperty.call(B.settings,key)?B.settings[key]:undefined;},
  all:function(){return Object.assign({},B.settings);}
};
function on(event,cb){
  if(typeof cb!=="function")return function(){};
  const key=String(event);
  let set=listeners.get(key);
  if(!set){set=new Set();listeners.set(key,set);}
  set.add(cb);
  return function(){set.delete(cb);};
}
Object.defineProperty(window,"orca",{value:Object.freeze({pluginId:B.pluginId,panelId:B.panelId,host:Object.freeze(host),settings:Object.freeze(settings),on:on}),writable:false,configurable:false});
})();</script>`

  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>${shim}`)
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html([^>]*)>/i, `<html$1><head>${shim}</head>`)
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${shim}</head><body>${html}</body></html>`
}

export function OrcaPanelPane({
  threadId,
  pluginId,
  panelId,
  title,
}: {
  readonly threadId: string
  readonly pluginId: string
  readonly panelId: string
  readonly title?: string
}) {
  const thread = useThread(threadId)
  const projectId = thread?.projectId
  const themePref = useApp((state) => `${state.prefs.theme}:${state.prefs.palette}:${state.prefs.accent}:${state.activeThemeProfileId ?? ""}`)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [nonce, setNonce] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()
  const [loaded, setLoaded] = useState<OrcaPanelLoadResult | undefined>()

  const token = useMemo(() => {
    const bytes = new Uint8Array(12)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  }, [pluginId, panelId, nonce])

  const loadPanel = useCallback(async (): Promise<void> => {
    if (projectId === undefined) return
    setLoading(true)
    setError(undefined)
    try {
      const raw = await projectRpc(projectId, "plugin.orca.panel.load", { pluginId, panelId })
      const parsed = parseOr(OrcaPanelLoadResultSchema, raw)
      if (parsed === undefined) {
        setError("Plugin panel returned an invalid response.")
        setLoaded(undefined)
      } else {
        setLoaded(parsed)
      }
    } catch (err) {
      setError(toHostError(err).message)
      setLoaded(undefined)
    } finally {
      setLoading(false)
    }
  }, [projectId, pluginId, panelId])

  useEffect(() => {
    void loadPanel()
  }, [loadPanel, nonce])

  // Sync Runrail theme CSS variables into the sandboxed panel whenever the app theme changes.
  useEffect(() => {
    const win = iframeRef.current?.contentWindow
    if (win === null || win === undefined || loaded === undefined) return
    win.postMessage({ type: "orca:theme", token, vars: readOrcaThemeVars() }, "*")
  }, [themePref, token, loaded])

  // Bridge Tier 2 `window.orca.host.call` messages to `plugin.orca.host.call` RPC.
  useEffect(() => {
    if (projectId === undefined) return
    const onMessage = (event: MessageEvent): void => {
      const win = iframeRef.current?.contentWindow
      if (win === null || win === undefined || event.source !== win) return
      const data = event.data as Record<string, unknown> | null
      if (data === null || typeof data !== "object" || data.token !== token || data.type !== "orca:host:call") return
      const requestId = typeof data.requestId === "string" ? data.requestId : ""
      const method = typeof data.method === "string" ? data.method : ""
      const params = typeof data.params === "object" && data.params !== null && !Array.isArray(data.params)
        ? (data.params as Record<string, unknown>)
        : {}

      void projectRpc(projectId, "plugin.orca.host.call", { pluginId, method, params })
        .then((res) => {
          const result = typeof res === "object" && res !== null && "result" in res ? (res as { result: unknown }).result : res
          if (method === "notifications.show" && typeof result === "object" && result !== null) {
            const note = result as { title?: unknown; body?: unknown }
            const msg = typeof note.body === "string" && note.body.length > 0 ? `${String(note.title ?? title ?? pluginId)}: ${note.body}` : String(note.title ?? title ?? pluginId)
            toast("info", msg)
          }
          win.postMessage({ type: "orca:host:response", token, requestId, ok: true, result }, "*")
        })
        .catch((err: unknown) => {
          win.postMessage({ type: "orca:host:response", token, requestId, ok: false, error: toHostError(err).message }, "*")
        })
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [projectId, pluginId, token, title])

  const srcDoc = useMemo(() => {
    if (loaded === undefined) return undefined
    return buildOrcaPanelSrcDoc(loaded.html, {
      pluginId: loaded.pluginId,
      panelId: loaded.panelId,
      token,
      settings: loaded.settings,
      themeVars: readOrcaThemeVars(),
    })
  }, [loaded, token])

  if (loading) {
    return (
      <div className="pane-loading">
        <Spinner size={12} /> Loading {title ?? panelId}…
      </div>
    )
  }

  if (error !== undefined || srcDoc === undefined) {
    return (
      <EmptyState
        title={`Could not load ${title ?? panelId}`}
        actions={
          <Button size="sm" icon={<RefreshCw size={14} />} onClick={() => setNonce((n) => n + 1)}>
            Reload panel
          </Button>
        }
      >
        {error ?? "This Orca plugin panel is unavailable."}
      </EmptyState>
    )
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", width: "100%" }}>
      <iframe
        ref={iframeRef}
        title={loaded?.title ?? title ?? panelId}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        style={{ border: 0, width: "100%", height: "100%", flex: 1, background: "var(--bg)" }}
      />
    </div>
  )
}
