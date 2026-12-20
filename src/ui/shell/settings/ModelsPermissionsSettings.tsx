import { Check, CircleAlert, Minus, ShieldCheck, X } from "lucide-react"
import { useState } from "react"
import { ACCESS_LABELS, ACCESS_ORDER, accessOf, type Access } from "../../../app/access"
import { confirmAction } from "../../../app/actions"
import { COMMON_RULE_TOOLS, isValidPermissionRule, MAX_PERMISSION_RULES, PRESET_GUARDRAILS, ruleKey } from "../../../app/approvalRules"
import { useCatalog } from "../../../app/catalog"
import { setStartDefault } from "../../../app/connectionSettings"
import { restartEngines } from "../../../app/engines"
import { BACKEND_LABELS } from "../../../app/persist"
import { selectionProblem, TOOL_BACKENDS, toolState, type ToolState } from "../../../app/picker"
import { setGlobalPermissionRules, setPrefs, setProjectPermissionRules, startSelection, useApp } from "../../../app/store"
import type { BackendId, PermissionPolicy, PermissionRule, Thinking } from "../../../host/types"
import { Button, cx, IconButton, Select } from "../../common"
import { ConnectionsPage } from "../../connections/ConnectionsPage"
import { ModelPicker } from "../../thread/ModelPicker"
import { ComputerSettings } from "../ComputerSettings"
import { IntegrationGrantsSection } from "../../views/Integrations"
import { Head, Row, usePrefs, useSettingsProject } from "./shared"

export function Models() {
  const prefs = usePrefs()
  const project = useApp((state) => state.projects.find((item) => item.id === (state.layout.activeProjectId ?? state.projects[0]?.id)))
  const catalog = useCatalog(project?.id)
  const start = startSelection(prefs)
  const known = catalog.loading || catalog.connectionsError !== undefined ? undefined : catalog.connections
  // Only tools the app can start; ones it cannot (no launch command yet) would only be noise here.
  // With connection settings, the providers list above offers every tool found here instead.
  const tools = catalog.tools !== undefined ? [] : catalog.harnesses.filter((tool) => listedTool(tool.id) && (TOOL_BACKENDS as readonly string[]).includes(tool.id))
  return (
    <div className="settings-page">
      <Head title="Models" lead="What a new thread starts with, and the connections models come through. Every thread changes its model and reasoning from the model menu in the composer." />
      <Row
        id="start-on"
        label="Default model and reasoning"
        hint={catalog.tools === undefined ? "What a new thread starts on, and how hard it thinks. Follows the model you last picked for a new thread. Claude Code, Codex, GitHub Copilot, and Pi run with the login they already have." : "What a new thread starts on, and how hard it thinks. Follows the model you last picked for a new thread; adding a provider never changes it."}
      >
        <ModelPicker
          className="is-field"
          side="bottom"
          align="end"
          catalog={catalog}
          value={{ ...start, thinking: prefs.defaultThinking }}
          problem={selectionProblem(start, known, prefs.developer, known === undefined ? undefined : catalog.tools)}
          busy={false}
          onPick={setStartDefault}
          onThinking={(defaultThinking: Thinking) => setPrefs({ defaultThinking })}
        />
      </Row>

      <div className="settings-embed" data-setting="connections">
        <ConnectionsPage />
      </div>

      {tools.length > 0 && (
        <>
          <h3 data-setting="coding-tools">Coding tools on this computer</h3>
          <ul className="provider-list">
            {tools.map((tool) => {
              // The model menu offers only the tools the app knows how to start.
              const offered = (TOOL_BACKENDS as readonly string[]).includes(tool.id)
              // What the engine found when it asked the tool about itself. Tools the app cannot start are listed as they are.
              const state: ToolState | "other" = offered ? toolState(catalog.harnesses, tool.id as BackendId) : "other"
              const usable = state === "ready" || state === "unknown"
              // A tool that was found but never said whether someone is signed in is not called ready.
              const unasked = state === "ready" && catalog.harnesses.find((item) => item.id === tool.id)?.signedIn === undefined
              const found = typeof tool.version === "string" && tool.version.length > 0 ? `Version ${tool.version}. ` : ""
              return (
                <li key={tool.id} className="provider-row">
                  <span className={cx("provider-state", usable ? "is-ok" : state === "signed-out" ? "is-warn" : "is-off")}>
                    {usable ? <Check size={12} /> : state === "signed-out" ? <CircleAlert size={12} /> : <Minus size={12} />}
                    {unasked ? "Installed" : TOOL_STATE_TEXT[state]}
                  </span>
                  <span className="provider-name">{offered ? BACKEND_LABELS[tool.id as BackendId] : (tool.name ?? tool.id)}</span>
                  <span className="provider-hint">
                    {state === "other"
                      ? "Needs a launch command, which the app cannot set yet."
                      : state === "missing"
                        ? "Not found on this computer."
                        : state === "signed-out"
                          ? "Sign in with the tool in a terminal, then refresh."
                          : unasked
                            ? `${found}Its login is not checked here.`
                            : `${found}Runs with its own login.`}
                  </span>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}

/**
 * The engine also reports its own loop, the recorded-session player, and the generic PTY adapter
 * for any command that prints JSON lines. None is a tool someone installs, so none is listed.
 */
const NOT_TOOLS: ReadonlySet<string> = new Set(["native", "replay", "pty"])

export function listedTool(id: string): boolean {
  return !NOT_TOOLS.has(id)
}

const TOOL_STATE_TEXT: Record<ToolState | "other", string> = {
  ready: "Ready",
  unknown: "In the model menu",
  missing: "Not installed",
  "signed-out": "Not signed in",
  other: "Not in the app",
}

const PERMISSION_TEXT: Record<Access, string> = {
  plan: "The agent reads the project and proposes steps. It changes nothing until you leave Plan.",
  ask: "The agent reads freely and asks before every edit, command, or network call.",
  "auto-edit": "Edits inside the workspace apply without asking. Commands and network calls still ask.",
  auto: "Claude Code's auto mode or Codex's Approve for me: the tool's own reviewer approves routine actions and stops risky ones. Other tools, and Claude Code where its auto mode is unavailable, ask instead.",
  full: "Everything runs without asking. Use only for workspaces you can throw away.",
}

function ScopedRulesEditor() {
  const prefs = usePrefs()
  const project = useSettingsProject()
  const projectRules = useApp((state) => (project === undefined ? undefined : state.projects.find((item) => item.id === project.id)?.permissionRules))
  const [scope, setScope] = useState<"global" | "project">(() => (project !== undefined ? "project" : "global"))
  const effectiveScope = scope === "project" && project !== undefined ? "project" : "global"
  const rules: readonly PermissionRule[] = effectiveScope === "project" ? (projectRules ?? []) : (prefs.permissionRules ?? [])
  const [policy, setPolicy] = useState<PermissionPolicy>("ask")
  const [tool, setTool] = useState("run_command")
  const [match, setMatch] = useState("")
  const [error, setError] = useState<string | undefined>()

  const save = (next: readonly PermissionRule[]): void => {
    if (effectiveScope === "project" && project !== undefined) {
      setProjectPermissionRules(project.id, next)
      restartEngines(project.id)
    } else {
      setGlobalPermissionRules(next)
      restartEngines()
    }
  }

  const addRule = (candidate: PermissionRule): void => {
    if (!isValidPermissionRule(candidate)) {
      setError("Enter a valid tool name (letters, numbers, _, ., :, or -) and a non-empty pattern without control characters.")
      return
    }
    const key = ruleKey(candidate)
    const filtered = rules.filter((item) => ruleKey(item) !== key)
    if (filtered.length >= MAX_PERMISSION_RULES) {
      setError(`You can save up to ${String(MAX_PERMISSION_RULES)} rules per scope.`)
      return
    }
    setError(undefined)
    save([...filtered, candidate])
    setMatch("")
  }

  const removeRule = (target: PermissionRule): void => {
    const key = ruleKey(target)
    save(rules.filter((item) => ruleKey(item) !== key))
  }

  const existingKeys = new Set(rules.map(ruleKey))

  return (
    <section className="scoped-rules" data-setting="scoped-approval-rules">
      <div className="scoped-rules-head">
        <div>
          <h3>Scoped approval rules</h3>
          <p className="setting-hint">Use * for any text and ? for one character. Deny takes priority. Rules apply when the native engine restarts after running work finishes.</p>
        </div>
        {project !== undefined && (
          <div className="segmented" role="tablist" aria-label="Rule scope">
            <button type="button" role="tab" aria-selected={effectiveScope === "project"} className={cx("segment", effectiveScope === "project" && "is-active")} onClick={() => setScope("project")}>
              {project.name}
            </button>
            <button type="button" role="tab" aria-selected={effectiveScope === "global"} className={cx("segment", effectiveScope === "global" && "is-active")} onClick={() => setScope("global")}>
              Global
            </button>
          </div>
        )}
      </div>
      <div className="scoped-rules-presets" aria-label="Quick-add guardrails">
        {PRESET_GUARDRAILS.map((preset) => {
          const added = existingKeys.has(ruleKey(preset.rule))
          return (
            <button
              key={preset.id}
              type="button"
              className={cx("preset-rule-chip", added && "is-added")}
              disabled={added}
              title={preset.description}
              onClick={() => addRule(preset.rule)}
            >
              <span className={cx("rule-badge", `is-${preset.rule.policy}`)}>{preset.rule.policy}</span>
              <span>{preset.label}</span>
            </button>
          )
        })}
      </div>
      <form
        className="scoped-rules-form"
        onSubmit={(event) => {
          event.preventDefault()
          addRule({ tool: tool.trim(), match: match.trim(), policy })
        }}
      >
        <Select label="Rule policy" value={policy} onChange={(next) => setPolicy(next as PermissionPolicy)}>
          <option value="ask">Always ask</option>
          <option value="deny">Deny</option>
          <option value="allow">Allow</option>
        </Select>
        <Select label="Tool" value={tool} onChange={setTool}>
          {COMMON_RULE_TOOLS.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </Select>
        <input
          type="text"
          className="scoped-rules-input"
          aria-label="Pattern"
          placeholder="Pattern, e.g. git push* or .github/workflows/*"
          value={match}
          maxLength={256}
          onChange={(event) => {
            setMatch(event.target.value)
            if (error !== undefined) setError(undefined)
          }}
        />
        <Button type="submit" size="sm" variant="secondary" disabled={match.trim().length === 0}>
          Add rule
        </Button>
      </form>
      {error !== undefined && <p className="setting-error">{error}</p>}
      {rules.length === 0 ? (
        <p className="setting-hint">No {effectiveScope === "project" ? "project" : "global"} rules yet. Pick a guardrail above or add a custom pattern.</p>
      ) : (
        <div className="scoped-rules-list" role="list">
          {rules.map((rule) => (
            <div key={ruleKey(rule)} className="scoped-rule-row" role="listitem">
              <span className={cx("rule-badge", `is-${rule.policy}`)}>{rule.policy}</span>
              <code className="scoped-rule-code">
                {rule.tool}: {rule.match}
              </code>
              <IconButton label={`Remove ${rule.tool} ${rule.match}`} size="sm" onClick={() => removeRule(rule)}>
                <X size={12} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export function Permissions() {
  const prefs = usePrefs()
  return (
    <div className="settings-page">
      <Head title="Permissions" lead="Where new threads start. Change it per thread from the composer toolbar, or with Shift-Tab while typing." />
      <div className="choice-list" role="radiogroup" aria-label="Default permissions" data-setting="default-permissions">
        {ACCESS_ORDER.map((id) => {
          const active = accessOf(prefs.defaultMode, prefs.defaultPermission) === id
          return (
            <button key={id} type="button" role="radio" aria-checked={active} className={cx("choice", active && "is-active", id === "full" && "is-danger")} onClick={() => {
                const choose = (): void => setPrefs(id === "plan" ? { defaultMode: "plan" } : { defaultMode: "agent", defaultPermission: id })
                if (id !== "full" || active) choose()
                else confirmAction({ title: "Start every new thread with full access?", body: PERMISSION_TEXT.full, confirm: "Use full access", danger: true, onConfirm: choose })
              }}>
              <span className="choice-radio" aria-hidden />
              <span className="choice-text">
                <span className="choice-label">{ACCESS_LABELS[id]}</span>
                <span className="choice-hint">{PERMISSION_TEXT[id]}</span>
              </span>
            </button>
          )
        })}
      </div>
      <ScopedRulesEditor />
      <IntegrationGrantsSection />
      <div className="callout">
        <ShieldCheck size={14} />
        <span>Approvals gate what the agent may do, but the agent still runs as your user. Local processes are not a sandbox for untrusted code; use a worktree or a container for risky work.</span>
      </div>
      <ComputerSettings />
    </div>
  )
}
