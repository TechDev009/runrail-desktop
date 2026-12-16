import { CheckCircle2, FlaskConical, ShieldCheck, XCircle } from "lucide-react"
import { useState } from "react"
import { runTestingMode, setVerifyBeforeDone, useTestingMode } from "../../app/testingMode"
import { Button, cx, Spinner } from "../common"

/**
 * Compact Testing Mode bar in ReviewPane:
 * - Shows `fcg affected` count + pass/fail status
 * - Lets the user run `.runrail/testing.json` in a scrubbed env
 * - Exposes the per-thread "Verify before done" gate toggle
 */
export function TestingBar({ threadId, workspace }: { readonly threadId: string; readonly workspace: string }) {
  const state = useTestingMode((s) => s.byThread[threadId])
  const [showLog, setShowLog] = useState(false)

  const status = state?.status ?? "idle"
  const verify = state?.verifyBeforeDone ?? false
  const affected = state?.affectedTests ?? []
  const lastRun = state?.lastRun

  return (
    <div className="testing-bar" role="region" aria-label="Testing Mode">
      <div className="testing-bar-row">
        <Button
          size="sm"
          variant="ghost"
          disabled={status === "running"}
          onClick={() => void runTestingMode(threadId, workspace, "unit")}
        >
          {status === "running" ? <Spinner size={12} /> : <FlaskConical size={12} />}
          {status === "running" ? "Running…" : "Run unit tests"}
        </Button>

        <label className="testing-gate-toggle" title="Block completion until verification passes (max 3 retries)">
          <input
            type="checkbox"
            checked={verify}
            onChange={(e) => setVerifyBeforeDone(threadId, e.target.checked)}
          />
          <ShieldCheck size={12} />
          Verify before done
        </label>

        <div className="pane-toolbar-spacer" />

        {affected.length > 0 && <span className="testing-meta">{affected.length} affected</span>}

        {lastRun !== undefined && (
          <button
            type="button"
            className={cx("testing-status-pill", lastRun.ok ? "is-pass" : "is-fail")}
            onClick={() => setShowLog((v) => !v)}
          >
            {lastRun.ok ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
            {lastRun.ok ? `Passed (${String(Math.round(lastRun.durationMs / 1000))}s)` : `Failed (${String(lastRun.exitCode)})`}
          </button>
        )}
      </div>

      {state?.haltedReason !== undefined && <div className="testing-halt-note">{state.haltedReason}</div>}

      {showLog && lastRun !== undefined && (
        <pre className="testing-log-tail">{lastRun.output.slice(-4000) || "(no output)"}</pre>
      )}
    </div>
  )
}
