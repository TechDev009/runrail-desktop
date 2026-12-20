import { Bot, Cable, ChevronDown, ChevronRight, Download, FileText, FolderOpen, GitBranch, History, Plus, Sparkles, Trash } from "lucide-react"
import { useEffect, useState } from "react"
import { confirmAction, openDialog, pickProject, reveal } from "../../../app/actions"
import { useCatalog } from "../../../app/catalog"
import { closeProject } from "../../../app/engines"
import { projectGitRow } from "../../../app/gitHosts"
import { useImportRevision } from "../../../app/otherTools"
import { useWords } from "../../../app/platformWords"
import { readAllProjectGit } from "../../../app/projectGit"
import { set, toast, useApp } from "../../../app/store"
import { getHost, toHostError } from "../../../host"
import { compactPath, plural } from "../../../lib/format"
import { Button, cx, IconButton, ProjectBadge } from "../../common"
import { ProjectSkills } from "../../views/Extensions"
import { ImportProviders } from "../ImportSettings"
import { ProjectFolders } from "../ProjectFolders"
import { ProjectGitLine, useCodeHostRecords } from "../ProjectGit"
import { ProjectSignIns } from "../ProjectSignIns"
import { SubagentEditor } from "../SubagentSettings"
import { GitSettings } from "./AgentSettings"
import { Head, useSettingsProject } from "./shared"

export function SkillsSection() {
  const project = useSettingsProject()
  const revision = useImportRevision((state) => state.skills)
  const [importing, setImporting] = useState(false)
  const [imported, setImported] = useState(0)
  const [skillCount, setSkillCount] = useState<number | undefined>()
  const importFolder = (): void => {
    if (project === undefined) return
    setImporting(true)
    getHost()
      .skillImport(project.path)
      .then((skill) => {
        if (skill === null) return
        toast("success", `${skill.name} copied into ${skill.path}.`)
        setImported((count) => count + 1)
      })
      .catch((caught: unknown) => toast("error", `Could not import the skill: ${toHostError(caught).message}`))
      .finally(() => setImporting(false))
  }
  return (
    <div className="settings-page" data-setting="skills">
      <div className="settings-head-row">
        <div className="settings-title-wrap">
          <h2>Skills</h2>
          {skillCount !== undefined && <span className="settings-pill is-accent is-count">{skillCount}</span>}
        </div>
        {project !== undefined && (
          <div className="settings-head-actions">
            <Button size="sm" icon={<Download size={14} />} onClick={() => openDialog({ kind: "other-tools", section: "skills", projectId: project.id })} data-setting="skill-from-tools" title="Skills set up in Claude Code, Codex, opencode, and Pi">
              From other tools…
            </Button>
            <Button size="sm" icon={<FolderOpen size={14} />} loading={importing} onClick={importFolder} data-setting="skill-import" title="Copy a folder with a SKILL.md into this project's .agents/skills">
              Import folder…
            </Button>
          </div>
        )}
      </div>
      <p className="settings-lead">
        {project === undefined ? "Open a project to manage its skills." : `Reusable playbooks for ${project.name} and your global library.`}
      </p>
      {project !== undefined && <ProjectSkills projectId={project.id} reloadSignal={imported + revision} onCountChange={setSkillCount} />}
    </div>
  )
}

export function Subagents() {
  const project = useSettingsProject()
  const catalog = useCatalog(project?.id)
  const [creating, setCreating] = useState(false)
  const [agentCount, setAgentCount] = useState<number | undefined>()
  const totalCount = agentCount === undefined ? undefined : agentCount + catalog.agents.length
  return (
    <div className="settings-page" data-setting="subagents">
      <div className="settings-head-row">
        <div className="settings-title-wrap">
          <h2>Subagents</h2>
          {totalCount !== undefined && <span className="settings-pill is-accent is-count">{totalCount}</span>}
        </div>
        {project !== undefined && (
          <div className="settings-head-actions">
            <Button size="sm" icon={<Download size={14} />} disabled={creating} title="Subagents set up in Claude Code and opencode" onClick={() => openDialog({ kind: "other-tools", section: "agents", projectId: project.id })} data-setting="subagent-import">
              From other tools…
            </Button>
            <Button size="sm" variant="primary" icon={<Plus size={14} />} disabled={creating} onClick={() => setCreating(true)}>
              Add subagent
            </Button>
          </div>
        )}
      </div>
      <p className="settings-lead">Specialists the main agent can delegate tasks to with their own context. Used by Claude Code threads.</p>
      {project === undefined ? (
        <p className="setting-hint">Open a project to manage its subagents.</p>
      ) : (
        <SubagentEditor project={project} creating={creating} onCreatingChange={setCreating} onCountChange={setAgentCount} />
      )}
      {project !== undefined && catalog.agents.length > 0 && (
        <>
          <h3>Offered by the engine</h3>
          <ul className="entry-list">
            {catalog.agents.map((agent) => (
              <li key={agent.id} className="entry-row">
                <span className="entry-mark" aria-hidden="true">
                  <Bot size={14} />
                </span>
                <span className="entry-text">
                  <span className="entry-head">
                    <span className="entry-name">{agent.role ?? agent.id}</span>
                    {agent.capabilities !== undefined && agent.capabilities.length > 0 && (
                      <span className="settings-pill is-info">{agent.capabilities.length === 1 ? "1 capability" : `${String(agent.capabilities.length)} capabilities`}</span>
                    )}
                  </span>
                  {agent.description !== undefined && <span className="entry-scope">{agent.description}</span>}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

export function Projects() {
  const words = useWords()
  const projects = useApp((state) => state.projects)
  const threads = useApp((state) => state.threads)
  const hosts = useCodeHostRecords()
  const [expanded, setExpanded] = useState<string | undefined>()
  // Opening the page reads each folder's remotes again, so a remote added on disk shows up.
  useEffect(() => {
    void readAllProjectGit(30_000)
  }, [])
  return (
    <div className="settings-page" data-setting="projects">
      <div className="settings-head-row">
        <div className="settings-title-wrap">
          <h2>Projects</h2>
          {projects.length > 0 && <span className="settings-pill is-accent is-count">{projects.length}</span>}
        </div>
        <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => void pickProject()}>
          Add project
        </Button>
      </div>
      <p className="settings-lead" data-setting="browser-sign-ins">
        Folders Runrail works in. Expand a project to add related folders, keep browser preview sign-ins, or confirm a git host. Removing one only takes it out of the sidebar.
      </p>
      {projects.length === 0 ? (
        <div className="entry-empty">
          <FolderOpen size={18} />
          <span>No projects yet. Add a folder to start working in it.</span>
        </div>
      ) : (
        <ul className="entry-list project-compact-list">
          {projects.map((project) => {
            const count = threads.filter((thread) => thread.projectId === project.id && thread.archived !== true).length
            const gitRow = projectGitRow(project, hosts.records)
            const folderCount = project.folders?.length ?? 0
            const isOpen = expanded === project.id
            const pathLabel = project.remote === undefined ? compactPath(project.path) : `${project.remote.host}:${project.path}`
            return (
              <li key={project.id} className={cx("project-compact-item", isOpen && "is-open")} data-setting={`project-${project.id}`}>
                <div className="project-compact-row">
                  <button
                    type="button"
                    className="project-compact-toggle"
                    aria-expanded={isOpen}
                    aria-label={`${isOpen ? "Collapse" : "Configure"} ${project.name}`}
                    onClick={() => setExpanded(isOpen ? undefined : project.id)}
                  >
                    <ProjectBadge id={project.id} name={project.name} size="md" />
                    <span className="entry-text">
                      <span className="entry-head">
                        <span className="entry-name">{project.name}</span>
                        {gitRow.host !== undefined && (
                          <span className={cx("settings-pill", gitRow.answer === "ask" && "is-warn")}>
                            <GitBranch size={11} />
                            {gitRow.answer === "ask" ? "Confirm host" : gitRow.text}
                          </span>
                        )}
                        {folderCount > 0 && <span className="settings-pill is-info">+{plural(folderCount, "folder")}</span>}
                        {project.browserSignIns === true && <span className="settings-pill is-ok">Saved sign-ins</span>}
                      </span>
                      <span className="entry-scope" title={project.remote === undefined ? project.path : `${project.remote.host}:${project.path}`}>
                        {pathLabel} · {count === 0 ? "no threads" : plural(count, "thread")}
                      </span>
                    </span>
                    <span className="project-compact-chevron" aria-hidden="true">
                      {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </span>
                  </button>
                  <span className="entry-actions">
                    {project.remote === undefined && (
                      <IconButton label={words.reveal} size="sm" onClick={() => void reveal(project.path)}>
                        <FolderOpen size={14} />
                      </IconButton>
                    )}
                    <IconButton
                      label={`Remove ${project.name}`}
                      size="sm"
                      onClick={() =>
                        confirmAction({
                          title: `Remove ${project.name}?`,
                          body: "The project and its threads leave the sidebar. Files on disk and engine history are not deleted.",
                          confirm: "Remove",
                          danger: true,
                          onConfirm: () => void closeProject(project.id),
                        })
                      }
                    >
                      <Trash size={14} />
                    </IconButton>
                  </span>
                </div>
                {isOpen && (
                  <div className="project-compact-drawer">
                    <ProjectGitLine project={project} records={hosts.records} onChanged={hosts.reload} />
                    {project.remote === undefined && <ProjectFolders project={project} />}
                    {project.remote === undefined && <ProjectSignIns project={project} />}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {hosts.problem !== undefined && <p className="setting-hint is-error">{hosts.problem}</p>}
      <GitSettings />
    </div>
  )
}

export function ImportSection() {
  const project = useSettingsProject()
  const tiles = [
    { id: "skills" as const, title: "Skills", hint: "Claude Code, Codex, opencode, Pi", icon: <Sparkles size={14} />, action: () => project !== undefined && openDialog({ kind: "other-tools", section: "skills", projectId: project.id }), needsProject: true },
    { id: "servers" as const, title: "MCP servers", hint: "Claude Code, Codex, Cursor, Gemini CLI", icon: <Cable size={14} />, action: () => project !== undefined && openDialog({ kind: "other-tools", section: "servers", projectId: project.id }), needsProject: true },
    { id: "agents" as const, title: "Subagents", hint: "Claude Code, opencode", icon: <Bot size={14} />, action: () => project !== undefined && openDialog({ kind: "other-tools", section: "agents", projectId: project.id }), needsProject: true },
    { id: "instructions" as const, title: "Instructions", hint: "Import global or project rules", icon: <FileText size={14} />, action: () => set({ settings: "instructions" }), needsProject: false },
  ]
  return (
    <div className="settings-page">
      <Head title="Import" lead="Bring over sessions, tools, and providers from other coding apps. Originals are never modified and secrets are never copied." />
      <h3>Past coding sessions</h3>
      <div className="settings-card" data-setting="import-sessions">
        <div className="settings-card-row">
          <div className="settings-card-row-main">
            <span className="entry-mark" aria-hidden="true">
              <History size={14} />
            </span>
            <div className="settings-card-row-copy">
              <div className="settings-card-row-title">Import sessions</div>
              <span className="settings-card-row-hint">
                {project === undefined ? "Open a project first; sessions are listed per folder." : `Copy transcripts recorded by other tools for ${project.name} into new threads.`}
              </span>
            </div>
          </div>
          <Button size="sm" variant="primary" disabled={project === undefined} onClick={() => project !== undefined && openDialog({ kind: "import", projectId: project.id })}>
            Choose sessions…
          </Button>
        </div>
      </div>
      <h3 data-setting="import-from-tools">Bring over from other tools</h3>
      <div className="import-grid">
        {tiles.map((tile) => (
          <div key={tile.id} className="import-tile">
            <span className="entry-mark" aria-hidden="true">
              {tile.icon}
            </span>
            <div className="import-tile-copy">
              <span className="import-tile-title">{tile.title}</span>
              <span className="import-tile-hint">{tile.hint}</span>
            </div>
            <Button size="sm" disabled={tile.needsProject && project === undefined} title={tile.needsProject && project === undefined ? "Open a project first" : undefined} onClick={tile.action}>
              {tile.id === "instructions" ? "Open" : "Import…"}
            </Button>
          </div>
        ))}
      </div>
      <h3 data-setting="import-providers">Providers from other tools</h3>
      <p className="setting-hint">Addresses and environment variable names found in Codex, Pi, and opencode.</p>
      <ImportProviders />
    </div>
  )
}
