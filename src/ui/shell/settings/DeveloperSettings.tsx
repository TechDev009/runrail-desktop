import { Check, CircleAlert, Minus, RotateCcw } from "lucide-react"
import { Fragment, useEffect, useState } from "react"
import { useShallow } from "zustand/react/shallow"
import { resetDiagnostics, useDiagnostics } from "../../../app/diagnostics"
import { projectCapability, projectContract } from "../../../app/engines"
import { BACKEND_LABELS } from "../../../app/persist"
import { reportProblem } from "../../../app/report"
import { runtimeOf, setPrefs, useApp } from "../../../app/store"
import { BACKENDS, getHost, toHostError, type BackendId, type EngineInfo } from "../../../host"
import { relativeTime } from "../../../lib/format"
import type { CapabilityState, Contract } from "../../../protocol/schemas"
import { Button, CopyButton, cx, IconButton, Select, Spinner, Toggle } from "../../common"
import { Head, Row, Section, usePrefs } from "./shared"

export function Developer() {
  const prefs = usePrefs()
  const { hostVersion, platform, startupMs, activeThreadId, projectId } = useApp(
    useShallow((state) => ({ hostVersion: state.hostVersion, platform: state.platform, startupMs: state.startupMs, activeThreadId: state.layout.activeThreadId, projectId: state.layout.activeProjectId ?? state.projects[0]?.id })),
  )
  const [serviceContract, setServiceContract] = useState<Contract | undefined>(() => (projectId === undefined ? undefined : projectContract(projectId)))
  const runtime = useApp((state) => (activeThreadId === undefined ? undefined : state.runtime[activeThreadId]))
  const diagnostics = useDiagnostics()
  const [engines, setEngines] = useState<{ list?: readonly EngineInfo[]; error?: string; loading: boolean }>({ loading: true })
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let live = true
    setEngines((current) => ({ ...current, loading: true }))
    getHost()
      .engineList()
      .then((list) => live && setEngines({ list, loading: false }))
      .catch((error: unknown) => live && setEngines({ error: toHostError(error).code, loading: false }))
    return () => {
      live = false
    }
  }, [nonce])

  // Without an open thread the project's own engine answers; both speak the same contract.
  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    projectCapability(projectId, "control")
      .then(() => live && setServiceContract(projectContract(projectId)))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [projectId])

  const contract = runtime?.contract ?? serviceContract
  const contractSource = runtime?.contract !== undefined ? " (open thread)" : serviceContract !== undefined ? " (project engine)" : ""
  const capabilities = Object.entries(contract?.capabilities ?? {}).sort(([left], [right]) => left.localeCompare(right))
  const counters = Object.entries(diagnostics.counters).sort(([left], [right]) => left.localeCompare(right))
  const report = JSON.stringify(
    {
      host: { kind: getHost().kind, version: hostVersion, platform, ...(startupMs === undefined ? {} : { startupMs }) },
      contract: contract === undefined ? undefined : { protocol: contract.protocol, apiVersion: contract.apiVersion, runrailVersion: contract.runrailVersion },
      engines: engines.list?.map((engine) => ({ state: engine.state, backend: engine.backend, instance: engine.instance })),
      counters: diagnostics.counters,
      recentErrors: diagnostics.lastCodes.map((entry) => entry.code),
      threadOpens: diagnostics.opens.map(({ backend, totalMs, items, steps }) => ({ backend, totalMs, items, steps: Object.fromEntries(steps) })),
      historyDrawn: diagnostics.paints.map(({ kind, ms, items }) => ({ kind, ms, items })),
      uptimeMs: Date.now() - diagnostics.startedAt,
    },
    null,
    2,
  )

  return (
    <div className="settings-page">
      <Head title="Advanced" lead="For trying Runrail without a model, and for reporting a problem. Nothing here changes how your threads run unless you turn it on." />
      <Section title="Developer">
        <Row id="developer-mode" label="Developer mode" hint="Adds the tools below to the app. Turn it off to hide them again; threads you started with them keep working.">
          <Toggle label="Developer mode" checked={prefs.developer} onChange={(developer) => setPrefs({ developer })} />
        </Row>
        {prefs.developer && (
          <Row label="New threads start on" hint="Replay plays a recorded session back. Runrail with no model picked uses the test model. Both cost nothing.">
            <Select value={prefs.defaultBackend} onChange={(next) => setPrefs({ defaultBackend: next as BackendId })} label="New threads start on">
              {BACKENDS.map((id) => (
                <option key={id} value={id}>
                  {BACKEND_LABELS[id]}
                </option>
              ))}
            </Select>
          </Row>
        )}
      </Section>
      <ul className="advanced-list" aria-label="What developer mode adds">
        {DEVELOPER_ADDS.map((item) => (
          <li key={item.title} className={cx(!prefs.developer && "is-off")}>
            <span className="advanced-title">{item.title}</span>
            <span className="advanced-text">{item.text}</span>
          </li>
        ))}
      </ul>

      <Section id="diagnostics" title="Troubleshooting">
        <Row id="report-problem" label="Report a problem" hint="Shows you a report of versions, your system, the engine's checks, and counts of error codes. Nothing leaves until you copy it or open it as a GitHub issue.">
          <Button size="sm" onClick={reportProblem}>
            Report…
          </Button>
        </Row>
        <Row label="Details for a bug report" hint="Versions, engine states, and counts of error codes. No prompts, file paths, keys, or model output are ever recorded here.">
          <CopyButton text={report} label="Copy details" />
        </Row>
      </Section>
      <details className="advanced-details">
        <summary>Show the details</summary>
      <h3>Host</h3>
      <dl className="kv">
        <dt>Shell</dt>
        <dd>{getHost().kind === "tauri" ? "Desktop" : "Browser preview"}</dd>
        <dt>Version</dt>
        <dd>{hostVersion === "" ? "-" : hostVersion}</dd>
        <dt>Platform</dt>
        <dd>{platform}</dd>
        <dt>This launch</dt>
        <dd title="From the moment the app's process started to saved state on screen">{startupMs === undefined ? "-" : `Ready in ${String(startupMs)} ms`}</dd>
        <dt>Counting since</dt>
        <dd>{relativeTime(diagnostics.startedAt)}</dd>
      </dl>

      <h3>Thread opens</h3>
      {diagnostics.opens.length === 0 ? (
        <p className="setting-hint">No thread has started its engine since the app opened.</p>
      ) : (
        <dl className="kv">
          {diagnostics.opens.map((open, index) => (
            <Fragment key={`${String(open.at)}-${String(index)}`}>
              <dt>{BACKEND_LABELS[open.backend as BackendId] ?? open.backend}</dt>
              <dd title={open.steps.map(([step, ms]) => `${step} ${String(ms)} ms`).join("\n")}>
                {`${String(open.totalMs)} ms, ${String(open.items)} items: ${open.steps.map(([step, ms]) => `${step} ${String(ms)}`).join(" · ")}`}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
      {diagnostics.paints.length > 0 && (
        <dl className="kv">
          {diagnostics.paints.map((paint, index) => (
            <Fragment key={`${String(paint.at)}-${String(index)}`}>
              <dt>{paint.kind === "first" ? "History drawn, first open" : "History drawn, revisit"}</dt>
              <dd>{`${String(paint.ms)} ms from the click, ${String(paint.items)} items`}</dd>
            </Fragment>
          ))}
        </dl>
      )}

      <h3>Engine contract{contractSource}</h3>
      {contract === undefined ? (
        <p className="setting-hint">{projectId === undefined ? "Open a project to inspect its engine contract." : activeThreadId !== undefined && runtimeOf(activeThreadId).engine === "ready" ? "The engine did not report a contract." : "Waiting for the project engine."}</p>
      ) : (
        <>
          <dl className="kv">
            <dt>Runrail</dt>
            <dd>{contract.runrailVersion ?? "-"}</dd>
            <dt>API</dt>
            <dd>{contract.apiVersion ?? "-"}</dd>
            <dt>Protocol</dt>
            <dd>{contract.protocol ?? "-"}</dd>
          </dl>
          {capabilities.length > 0 && (
            <div className="capability-grid">
              {capabilities.map(([name, state]) => (
                <span key={name} className={cx("capability", `is-${state}`)} title={`${name}: ${CAPABILITY_TEXT[state]}`}>
                  {state === "available" ? <Check size={10} /> : state === "configurable" ? <CircleAlert size={10} /> : <Minus size={10} />}
                  {name}
                  {state !== "available" && <span className="capability-state">{CAPABILITY_TEXT[state]}</span>}
                </span>
              ))}
            </div>
          )}
        </>
      )}

      <h3>
        Engines
        <IconButton label="Refresh engines" size="sm" onClick={() => setNonce((value) => value + 1)} disabled={engines.loading}>
          {engines.loading ? <Spinner size={12} /> : <RotateCcw size={12} />}
        </IconButton>
      </h3>
      {engines.error !== undefined ? (
        <p className="setting-hint is-error">Could not list engines ({engines.error}).</p>
      ) : engines.list === undefined ? null : engines.list.length === 0 ? (
        <p className="setting-hint">No engines are running.</p>
      ) : (
        <table className="diag-table">
          <thead>
            <tr>
              <th>Kind</th>
              <th>Backend</th>
              <th>State</th>
              <th>Instance</th>
            </tr>
          </thead>
          <tbody>
            {engines.list.map((engine) => (
              <tr key={engine.engineId}>
                <td>{engine.engineId.startsWith("svc-") ? "Project service" : "Thread"}</td>
                <td>{BACKEND_LABELS[engine.backend as BackendId] ?? engine.backend}</td>
                <td className={cx(engine.state === "exited" && "is-muted")}>{engine.state}</td>
                <td>{engine.instance}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>
        Counters
        <IconButton label="Reset counters" size="sm" onClick={resetDiagnostics}>
          <RotateCcw size={12} />
        </IconButton>
      </h3>
      {counters.length === 0 ? (
        <p className="setting-hint">Nothing recorded yet.</p>
      ) : (
        <table className="diag-table">
          <tbody>
            {counters.map(([code, count]) => (
              <tr key={code}>
                <td className="mono">{code}</td>
                <td className="num">{count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {diagnostics.lastCodes.length > 0 && (
        <>
          <h3>Recent error codes</h3>
          <ul className="diag-codes">
            {diagnostics.lastCodes.map((entry, index) => (
              <li key={`${entry.code}-${String(entry.at)}-${String(index)}`}>
                <code>{entry.code}</code>
                <span className="muted">{relativeTime(entry.at)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      </details>
    </div>
  )
}

/** What turning on developer mode adds, one line each, so the switch says what it does. */
const DEVELOPER_ADDS: readonly { readonly title: string; readonly text: string }[] = [
  { title: "Test model", text: "A scripted stand-in that answers without any provider, for trying the app. It is not an AI and does not read your code." },
  { title: "Recorded sessions", text: "Play a saved session back step by step instead of calling a model." },
  { title: "Share record", text: "A summary of a thread with its status and timings and none of its messages, to attach to a bug report." },
  { title: "Engine names", text: "The model menu and thread details show the engine's own names for what a thread runs on." },
]

const CAPABILITY_TEXT: Record<CapabilityState, string> = { available: "available", configurable: "needs setup", unavailable: "unavailable" }
