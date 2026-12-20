import { ExternalLink, GitBranch, Layers, Lock, Plus, Send, ShieldAlert, ShieldCheck, SlidersHorizontal, Sparkles, Square, SquarePen, X } from "lucide-react"
import { useMemo, useRef, useState } from "react"
import { confirmAction, startNewThread } from "../../app/actions"
import { runningTool } from "../../app/attention"
import { cancel } from "../../app/engines"
import {
  addProtectedPath,
  addThreadScope,
  agentColorIndex,
  broadcastToThreads,
  launchSwarmWorkstreams,
  MAX_BROADCAST_THREADS,
  MAX_SWARM_BOARD_ROWS,
  planSwarmWorkstreams,
  protectedPathHits,
  removeProtectedPath,
  removeThreadScope,
  runIdeVerification,
  setIdeSwarmBoardOpen,
  setSwarmGuardrails,
  useIdeSwarm,
  type SwarmWorkstreamDraft,
} from "../../app/ideSwarm"
import { get, openThread, toast, useApp } from "../../app/store"
import { setVerifyBeforeDone, useTestingMode } from "../../app/testingMode"
import { pendingApprovals } from "../../thread/reducer"
import type { GitEntry } from "../../protocol/schemas"
import { cx, IconButton, StatusIcon, statusLabel } from "../common"
import { useProject } from "../hooks"

function summarizeGitChanges(entries: readonly GitEntry[]): {
  readonly added: number
  readonly modified: number
  readonly deleted: number
  readonly total: number
} {
  let added = 0
  let modified = 0
  let deleted = 0
  for (const entry of entries) {
    if (entry.untracked) {
      added += 1
      continue
    }
    const code = entry.index !== "." && entry.index !== " " ? entry.index : entry.worktree
    if (code === "A") added += 1
    else if (code === "D") deleted += 1
    else modified += 1
  }
  return { added, modified, deleted, total: entries.length }
}

/**
 * Phase 1: Swarm Mission Control Board.
 *
 * Shows all active (non-archived) agent threads for the current project in a single dense
 * control table with live status, active tool phase, color-coded file changes, pending approval count,
 * and explicit-selection broadcast controls.
 */
export function IdeSwarmBoard({
  projectId,
  activeThreadId,
}: {
  readonly projectId?: string
  readonly activeThreadId?: string
}) {
  const project = useProject(projectId)
  const threads = useApp((state) => state.threads)
  // Narrow primitive signature: only re-renders when a thread's status, active tool, approval count, or git change breakdown changes.
  const fleetSig = useApp((state) => {
    if (projectId === undefined) return ""
    return state.threads
      .filter((t) => t.projectId === projectId && t.archived !== true)
      .slice(0, MAX_SWARM_BOARD_ROWS)
      .map((t) => {
        const rt = state.runtime[t.id]
        const tl = rt?.timeline
        const toolKey = tl !== undefined ? runningTool(tl)?.key ?? "" : ""
        const approvals = tl !== undefined ? pendingApprovals(tl).length : 0
        const changes = summarizeGitChanges(state.git[t.id]?.status?.entries ?? [])
        return `${t.id}:${tl?.status ?? "idle"}:${toolKey}:${String(approvals)}:${String(changes.added)}/${String(changes.modified)}/${String(changes.deleted)}:${String(t.updatedAt)}`
      })
      .join("|")
  })

  const scopesByThread = useIdeSwarm((state) => state.scopesByThread)
  const guardrails = useIdeSwarm((state) => state.guardrails)
  const testingByThread = useTestingMode((state) => state.byThread)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [broadcastText, setBroadcastText] = useState("")
  const [scopeEditId, setScopeEditId] = useState<string | null>(null)
  const [scopeDraft, setScopeDraft] = useState("")
  const [guardrailsOpen, setGuardrailsOpen] = useState(false)
  const [protectedDraft, setProtectedDraft] = useState("")
  const [plannerOpen, setPlannerOpen] = useState(false)
  const [plannerGoal, setPlannerGoal] = useState("")
  const [plannerLoading, setPlannerLoading] = useState(false)
  const [plannedStreams, setPlannedStreams] = useState<readonly SwarmWorkstreamDraft[]>([])
  const [selectedStreams, setSelectedStreams] = useState<ReadonlySet<string>>(() => new Set())
  const plannerSeqRef = useRef(0)
  const [lastProjectId, setLastProjectId] = useState(projectId)
  if (projectId !== lastProjectId) {
    plannerSeqRef.current += 1
    setLastProjectId(projectId)
    if (selectedIds.size > 0) setSelectedIds(new Set())
    if (scopeEditId !== null) setScopeEditId(null)
    if (plannedStreams.length > 0) setPlannedStreams([])
    if (plannerLoading) setPlannerLoading(false)
  }

  const submitProtectedPath = (): void => {
    const res = addProtectedPath(protectedDraft)
    if (res === "added") setProtectedDraft("")
    else if (res === "duplicate") toast("info", "Protected path already exists.")
    else if (res === "limit") toast("error", "Protected path limit reached (24).")
    else toast("error", "Invalid path glob (use relative paths like migrations/**).")
  }

  const runPlanner = (): void => {
    if (project === undefined || project.remote !== undefined || plannerGoal.trim().length === 0) return
    const seq = ++plannerSeqRef.current
    setPlannerLoading(true)
    void planSwarmWorkstreams(project.path, plannerGoal)
      .then((streams) => {
        if (plannerSeqRef.current !== seq) return
        setPlannedStreams(streams)
        setSelectedStreams(new Set(streams.map((s) => s.id)))
      })
      .finally(() => {
        if (plannerSeqRef.current === seq) setPlannerLoading(false)
      })
  }

  const handleLaunchPlan = (): void => {
    if (project === undefined) return
    const chosen = plannedStreams.filter((s) => selectedStreams.has(s.id))
    if (chosen.length === 0) return
    const go = (): void => {
      const launched = launchSwarmWorkstreams(project.id, chosen)
      if (launched > 0) {
        setPlannedStreams([])
        setPlannerGoal("")
        setPlannerOpen(false)
      }
    }
    if (chosen.length > 2) {
      confirmAction({
        title: `Launch ${String(chosen.length)} scoped swarm agents?`,
        body: `This will create ${String(chosen.length)} threads with soft-lock scopes and dispatch staggered prompts.`,
        confirm: "Launch swarm",
        onConfirm: go,
      })
      return
    }
    go()
  }

  const submitScope = (threadId: string): void => {
    const res = addThreadScope(threadId, scopeDraft)
    if (res === "added") {
      setScopeDraft("")
      setScopeEditId(null)
    } else if (res === "duplicate") {
      toast("info", "Scope pattern already added for this worktree.")
    } else if (res === "limit") {
      toast("error", "Scope limit reached (12 patterns per worktree).")
    } else {
      toast("error", "Invalid scope glob (use relative paths like src/auth/**).")
    }
  }

  const rows = useMemo(() => {
    if (projectId === undefined) return []
    const state = get()
    return threads
      .filter((t) => t.projectId === projectId && t.archived !== true)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SWARM_BOARD_ROWS)
      .map((thread) => {
        const rt = state.runtime[thread.id]
        const tl = rt?.timeline
        const status = tl?.status ?? "idle"
        const activeTool = tl !== undefined ? runningTool(tl) : undefined
        const approvals = tl !== undefined ? pendingApprovals(tl).length : 0
        const gitEntries = state.git[thread.id]?.status?.entries ?? []
        const changes = summarizeGitChanges(gitEntries)
        const protectedHits = protectedPathHits(gitEntries.map((e) => e.path), guardrails.protectedPaths)
        const branch = thread.worktree?.branch ?? state.git[thread.id]?.status?.branch ?? "HEAD"
        return {
          thread,
          status,
          activeToolName: activeTool?.presentation.title || activeTool?.name,
          approvals,
          changes,
          protectedHits,
          branch,
          colorIndex: agentColorIndex(thread.id),
        }
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, threads, fleetSig, guardrails.protectedPaths])

  const liveSelected = useMemo(() => {
    const valid = new Set(rows.map((r) => r.thread.id))
    return [...selectedIds].filter((id) => valid.has(id))
  }, [rows, selectedIds])

  const toggleSelect = (id: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else if (next.size < MAX_BROADCAST_THREADS) next.add(id)
      return next
    })
  }

  const handleBroadcast = (): void => {
    const text = broadcastText.trim()
    if (liveSelected.length === 0 || text.length === 0) return
    const run = (): void => {
      const count = broadcastToThreads(liveSelected, text)
      if (count > 0) setBroadcastText("")
    }
    if (liveSelected.length > 3) {
      confirmAction({
        title: `Send instruction to ${String(liveSelected.length)} agents?`,
        body: `This will dispatch your message to ${String(liveSelected.length)} selected threads simultaneously.`,
        confirm: "Broadcast",
        onConfirm: run,
      })
      return
    }
    run()
  }

  const runningCount = rows.filter((r) => r.status === "running" || r.status === "waiting").length
  const waitingApprovals = rows.reduce((sum, r) => sum + r.approvals, 0)

  return (
    <div className="ide-swarm-board" role="region" aria-label="Swarm Mission Control">
      <div className="ide-swarm-head">
        <div className="ide-swarm-title">
          <Layers size={14} className="ide-swarm-title-icon" />
          <span className="ide-swarm-title-text">Swarm Control</span>
          {project !== undefined && (
            <span className="ide-swarm-project" title={project.name}>
              {project.name}
            </span>
          )}
          <span className="ide-swarm-pill">{rows.length} threads</span>
          {runningCount > 0 && <span className="ide-swarm-pill is-active">{runningCount} active</span>}
          {waitingApprovals > 0 && <span className="ide-swarm-pill is-error">{waitingApprovals} waiting</span>}
        </div>
        <div className="ide-swarm-head-actions">
          {project !== undefined && project.remote === undefined && (
            <button
              type="button"
              className={cx("ide-swarm-head-btn", plannerOpen && "is-active")}
              title="Split a multi-part goal into disjoint module workstreams via FCG"
              onClick={() => setPlannerOpen((v) => !v)}
            >
              <Sparkles size={12} />
              <span className="ide-swarm-btn-label">Split into Swarm</span>
            </button>
          )}
          <button
            type="button"
            className={cx("ide-swarm-head-btn", guardrailsOpen && "is-active")}
            title="Configure concurrent agent limits, file warnings, and protected paths"
            onClick={() => setGuardrailsOpen((v) => !v)}
          >
            <SlidersHorizontal size={12} />
            <span className="ide-swarm-btn-label">Guardrails</span>
          </button>
          {project !== undefined && (
            <button
              type="button"
              className="ide-swarm-head-btn is-primary"
              title="Start a new agent thread in this project"
              onClick={() => startNewThread(project.id)}
            >
              <SquarePen size={12} />
              <span className="ide-swarm-btn-label">New agent</span>
            </button>
          )}
          <IconButton label="Close Swarm Board" size="sm" onClick={() => setIdeSwarmBoardOpen(false)}>
            <X size={14} />
          </IconButton>
        </div>
      </div>

      {guardrailsOpen && (
        <div className="ide-guardrails-bar" role="region" aria-label="Swarm guardrails">
          <div className="ide-guardrails-grid">
            <label className="ide-guardrail-field">
              <span>Max concurrent agents</span>
              <input
                type="number"
                min={1}
                max={16}
                value={guardrails.maxConcurrentAgents}
                onChange={(e) => setSwarmGuardrails({ maxConcurrentAgents: Number(e.target.value) || 1 })}
              />
            </label>
            <label className="ide-guardrail-field">
              <span>Warn files / worktree</span>
              <input
                type="number"
                min={1}
                max={100}
                value={guardrails.maxFilesPerTurn}
                onChange={(e) => setSwarmGuardrails({ maxFilesPerTurn: Number(e.target.value) || 1 })}
              />
            </label>
          </div>
          <div className="ide-swarm-scopes">
            <span className="muted" style={{ fontSize: 10.5 }}>Protected paths:</span>
            {guardrails.protectedPaths.map((pattern) => (
              <span key={pattern} className="ide-scope-chip">
                <ShieldAlert size={9} />
                <span>{pattern}</span>
                <button
                  type="button"
                  className="ide-review-chip-rm"
                  aria-label={`Remove protected path ${pattern}`}
                  onClick={() => removeProtectedPath(pattern)}
                >
                  <X size={9} />
                </button>
              </span>
            ))}
            <span className="ide-scope-editor">
              <input
                type="text"
                className="ide-scope-input"
                value={protectedDraft}
                placeholder="migrations/**"
                onChange={(e) => setProtectedDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    submitProtectedPath()
                  }
                }}
              />
              <button type="button" className="ide-pin-btn" onClick={submitProtectedPath}>
                Add
              </button>
            </span>
          </div>
        </div>
      )}

      {plannerOpen && project !== undefined && project.remote === undefined && (
        <div className="ide-planner-bar" role="region" aria-label="FCG Split into Swarm planner">
          <div className="ide-planner-input-row">
            <input
              type="text"
              className="ide-steer-input"
              value={plannerGoal}
              placeholder="Describe a multi-part goal to split into disjoint module workstreams via FCG…"
              onChange={(e) => setPlannerGoal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  runPlanner()
                }
              }}
            />
            <button
              type="button"
              className="ide-agent-action"
              disabled={plannerLoading || plannerGoal.trim().length === 0}
              onClick={runPlanner}
            >
              <Sparkles size={11} /> {plannerLoading ? "Planning…" : "Plan with FCG"}
            </button>
          </div>
          {plannedStreams.length > 0 && (
            <div className="ide-planner-preview">
              <div className="ide-planner-cards">
                {plannedStreams.map((ws) => {
                  const on = selectedStreams.has(ws.id)
                  return (
                    <label key={ws.id} className={cx("ide-planner-card", on && "is-selected")}>
                      <div className="ide-planner-card-top">
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() =>
                            setSelectedStreams((prev) => {
                              const next = new Set(prev)
                              if (next.has(ws.id)) next.delete(ws.id)
                              else next.add(ws.id)
                              return next
                            })
                          }
                        />
                        <span className="ide-swarm-name">{ws.title}</span>
                        <span className="ide-scope-chip">{ws.scopePattern}</span>
                        {ws.touchesProtected && (
                          <span className="ide-swarm-approval">
                            <ShieldAlert size={10} /> protected
                          </span>
                        )}
                      </div>
                      {ws.sampleFiles.length > 0 && (
                        <div className="ide-planner-files">{ws.sampleFiles.slice(0, 4).join(" · ")}</div>
                      )}
                    </label>
                  )
                })}
              </div>
              <div className="ide-planner-foot">
                <span className="muted">Preview & confirm before launching (max {String(guardrails.maxConcurrentAgents)} concurrent agents).</span>
                <button
                  type="button"
                  className="ide-agent-action"
                  disabled={selectedStreams.size === 0}
                  onClick={handleLaunchPlan}
                >
                  <Send size={11} /> Launch {selectedStreams.size} agent{selectedStreams.size === 1 ? "" : "s"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="ide-swarm-broadcast">
        <input
          type="text"
          className="ide-steer-input"
          value={broadcastText}
          placeholder={
            liveSelected.length === 0
              ? "Select threads below to broadcast a coordinated instruction…"
              : `Broadcast instruction to ${String(liveSelected.length)} selected agent${liveSelected.length === 1 ? "" : "s"}…`
          }
          onChange={(e) => setBroadcastText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault()
              handleBroadcast()
            }
          }}
        />
        <button
          type="button"
          className="ide-agent-action"
          disabled={liveSelected.length === 0 || broadcastText.trim().length === 0}
          onClick={handleBroadcast}
        >
          <Send size={11} /> Broadcast ({liveSelected.length})
        </button>
      </div>

      <div className="ide-swarm-list">
        {rows.length === 0 ? (
          <div className="sidebar-note">No active threads in this project yet.</div>
        ) : (
          rows.map((row) => {
            const checked = selectedIds.has(row.thread.id)
            const isCurrent = row.thread.id === activeThreadId
            const busy = row.status === "running" || row.status === "waiting"
            const threadTitle = row.thread.titled ? row.thread.title : "New thread"
            const scopes = scopesByThread[row.thread.id] ?? []
            const editingScope = scopeEditId === row.thread.id
            const showScopesRow = scopes.length > 0 || editingScope
            const changeSummaryTitle =
              row.changes.total === 0
                ? "Working tree clean"
                : [
                    row.changes.added > 0 ? `${String(row.changes.added)} added` : "",
                    row.changes.modified > 0 ? `${String(row.changes.modified)} edited` : "",
                    row.changes.deleted > 0 ? `${String(row.changes.deleted)} deleted` : "",
                  ]
                    .filter(Boolean)
                    .join(", ")
            return (
              <div key={row.thread.id} className={cx("ide-swarm-row", isCurrent && "is-current")}>
                <input
                  type="checkbox"
                  className="ide-swarm-check"
                  checked={checked}
                  aria-label={`Select ${threadTitle} for broadcast`}
                  onChange={() => toggleSelect(row.thread.id)}
                />
                <span className={cx("ide-presence-dot", `is-c${String(row.colorIndex)}`)} aria-hidden />
                <div className="ide-swarm-main">
                  <div className="ide-swarm-row-top">
                    <span className="ide-swarm-name" title={threadTitle}>{threadTitle}</span>
                  </div>
                  <div className="ide-swarm-row-meta">
                    <span className="ide-swarm-status">
                      <StatusIcon status={row.status} size={11} />
                      <span>{statusLabel(row.status)}</span>
                    </span>
                    <span className="ide-swarm-branch" title={`Branch: ${row.branch}`}>
                      <GitBranch size={10} />
                      <span>{row.branch}</span>
                    </span>
                    {row.activeToolName !== undefined && <span className="ide-swarm-tool">tool: {row.activeToolName}</span>}
                    {row.changes.total === 0 ? (
                      <span className="ide-swarm-changes is-clean" title={changeSummaryTitle}>
                        Clean
                      </span>
                    ) : (
                      <span className="ide-swarm-changes" title={changeSummaryTitle}>
                        {row.changes.added > 0 && (
                          <span className="ide-swarm-change-stat is-added">
                            <span className="ide-swarm-change-dot" aria-hidden />
                            {row.changes.added}
                          </span>
                        )}
                        {row.changes.modified > 0 && (
                          <span className="ide-swarm-change-stat is-modified">
                            <span className="ide-swarm-change-dot" aria-hidden />
                            {row.changes.modified}
                          </span>
                        )}
                        {row.changes.deleted > 0 && (
                          <span className="ide-swarm-change-stat is-deleted">
                            <span className="ide-swarm-change-dot" aria-hidden />
                            {row.changes.deleted}
                          </span>
                        )}
                        <span className="ide-swarm-changes-label">
                          {row.changes.total === 1 ? "file" : "files"}
                        </span>
                      </span>
                    )}
                    {row.approvals > 0 && (
                      <span className="ide-swarm-approval">
                        <ShieldAlert size={11} /> {row.approvals} approval{row.approvals === 1 ? "" : "s"}
                      </span>
                    )}
                    {(row.protectedHits.length > 0 || row.changes.total > guardrails.maxFilesPerTurn) && (
                      <span
                        className="ide-swarm-approval"
                        title={
                          row.protectedHits.length > 0
                            ? `Protected: ${row.protectedHits.slice(0, 4).join(", ")}`
                            : `Changed files exceed guardrail (${String(guardrails.maxFilesPerTurn)})`
                        }
                      >
                        <ShieldAlert size={11} />{" "}
                        {row.protectedHits.length > 0
                          ? `${String(row.protectedHits.length)} protected`
                          : `>${String(guardrails.maxFilesPerTurn)} files`}
                      </span>
                    )}
                    {!showScopesRow && (
                      <button
                        type="button"
                        className="ide-scope-add"
                        title="Add soft-lock scope glob for this worktree"
                        onClick={() => {
                          setScopeEditId(row.thread.id)
                          setScopeDraft("")
                        }}
                      >
                        <Plus size={10} /> scope
                      </button>
                    )}
                  </div>
                  {showScopesRow && (
                    <div className="ide-swarm-scopes">
                      {scopes.map((pattern) => (
                        <span key={pattern} className="ide-scope-chip" title={`Soft-lock scope: ${pattern}`}>
                          <Lock size={9} />
                          <span>{pattern}</span>
                          <button
                            type="button"
                            className="ide-review-chip-rm"
                            aria-label={`Remove scope ${pattern}`}
                            onClick={() => removeThreadScope(row.thread.id, pattern)}
                          >
                            <X size={9} />
                          </button>
                        </span>
                      ))}
                      {editingScope ? (
                        <span className="ide-scope-editor">
                          <input
                            type="text"
                            className="ide-scope-input"
                            value={scopeDraft}
                            placeholder="src/auth/**"
                            autoFocus
                            onChange={(e) => setScopeDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault()
                                submitScope(row.thread.id)
                              } else if (e.key === "Escape") {
                                setScopeEditId(null)
                                setScopeDraft("")
                              }
                            }}
                          />
                          <button type="button" className="ide-pin-btn" onClick={() => submitScope(row.thread.id)}>
                            Add
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="ide-scope-add"
                          title="Add soft-lock scope glob for this worktree"
                          onClick={() => {
                            setScopeEditId(row.thread.id)
                            setScopeDraft("")
                          }}
                        >
                          <Plus size={10} /> scope
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div className="ide-swarm-row-actions">
                  {(() => {
                    const testState = testingByThread[row.thread.id]
                    const root = project && project.remote === undefined ? row.thread.worktree?.cwd ?? project.path : undefined
                    const label =
                      testState?.status === "running"
                        ? "Verifying…"
                        : testState?.status === "passed"
                          ? "Pass"
                          : testState?.status === "halted"
                            ? "Halted"
                            : testState?.status === "failed"
                              ? `Fail ${String(testState.retriesUsed)}/${String(testState.maxRetries)}`
                              : testState?.verifyBeforeDone
                                ? "Auto"
                                : "Verify"
                    return (
                      <>
                        {root !== undefined && (
                          <button
                            type="button"
                            className={cx(
                              "ide-pin-btn",
                              testState?.status === "passed" && "is-verify-pass",
                              (testState?.status === "failed" || testState?.status === "halted") && "is-verify-fail",
                              testState?.verifyBeforeDone && testState.status === "idle" && "is-pinned",
                            )}
                            title="Click to run verification; Shift+Click to toggle Auto-Verify before done"
                            disabled={testState?.status === "running"}
                            onClick={(e) => {
                              if (e.shiftKey) {
                                setVerifyBeforeDone(row.thread.id, !(testState?.verifyBeforeDone === true))
                                return
                              }
                              void runIdeVerification(row.thread.id, root, "suite", false)
                            }}
                          >
                            <ShieldCheck size={11} /> {label}
                          </button>
                        )}
                        {busy && (
                          <button
                            type="button"
                            className="ide-pin-btn"
                            title="Stop active turn"
                            onClick={() => void cancel(row.thread.id)}
                          >
                            <Square size={10} /> Stop
                          </button>
                        )}
                        <button
                          type="button"
                          className="ide-pin-btn"
                          title="Focus this worktree in IDE"
                          onClick={() => {
                            openThread(row.thread.id)
                            setIdeSwarmBoardOpen(false)
                          }}
                        >
                          <ExternalLink size={11} /> Open
                        </button>
                      </>
                    )
                  })()}
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
