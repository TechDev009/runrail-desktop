import { Bot, Cable, ChevronDown, ChevronRight, Download, FileText, Folder, FolderOpen, FolderPlus, GitBranch, History, KeyRound, MessageSquare, Plus, Search, Sparkles, Trash, X } from "lucide-react"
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
import { Head, Section, useSettingsProject } from "./shared"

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
  const [query, setQuery] = useState("")
  // Opening the page reads each folder's remotes again, so a remote added on disk shows up.
  useEffect(() => {
    void readAllProjectGit(30_000)
  }, [])
  const trimmed = query.trim().toLowerCase()
  const filtered = trimmed.length === 0
    ? projects
    : projects.filter((project) => project.name.toLowerCase().includes(trimmed) || project.path.toLowerCase().includes(trimmed))
  return (
    <div className="settings-page" data-setting="projects">
      <Head
        title="Projects"
        lead="Manage project folders, related directories, saved sign-ins, and Git defaults."
        actions={
          <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => void pickProject()}>
            Add project
          </Button>
        }
      />
      {projects.length > 5 && (
        <div className="skills-search projects-search">
          <Search size={14} aria-hidden="true" />
          <input
            value={query}
            placeholder="Filter projects…"
            aria-label="Filter projects"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query.length > 0 && (
            <button type="button" className="search-clear" aria-label="Clear filter" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </div>
      )}
      <Section id="projects-list" title="Added folders" count={projects.length}>
        {projects.length === 0 ? (
          <div className="entry-empty projects-empty">
            <FolderOpen size={18} />
            <span>No projects yet. Add a folder to start working in it.</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="entry-empty projects-empty">
            <Search size={16} />
            <span>No projects match “{query.trim()}”.</span>
          </div>
        ) : (
          <ul className="project-compact-list" data-setting="browser-sign-ins">
            {filtered.map((project) => {
              const count = threads.filter((thread) => thread.projectId === project.id && thread.archived !== true).length
              const gitRow = projectGitRow(project, hosts.records)
              const folderCount = project.folders?.length ?? 0
              const isOpen = expanded === project.id
              const pathLabel = project.remote === undefined ? compactPath(project.path) : `${project.remote.host}:${project.path}`
              const needsHostConfirm = gitRow.host !== undefined && gitRow.answer === "ask"
              const hasDrawerContent = needsHostConfirm || project.remote === undefined
              const remoteLabel =
                gitRow.host !== undefined && gitRow.answer !== "ask"
                  ? (project.connectedTo?.path ?? gitRow.host)
                  : undefined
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
                      <span className="project-compact-chevron" aria-hidden="true">
                        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </span>
                      <ProjectBadge id={project.id} name={project.name} size="md" />
                      <span className="entry-text">
                        <span className="entry-head">
                          <span className="entry-name">{project.name}</span>
                          {gitRow.host !== undefined && !needsHostConfirm && (
                            <ProjectServiceMark service={gitRow.service} title={gitRow.text} />
                          )}
                          {needsHostConfirm && (
                            <span className="settings-pill is-warn">
                              <GitBranch size={11} />
                              Confirm host
                            </span>
                          )}
                        </span>
                        <span className="project-meta-row" title={project.remote === undefined ? project.path : `${project.remote.host}:${project.path}`}>
                          <span className="project-meta-item is-path">
                            <Folder size={11} aria-hidden="true" />
                            <span>{pathLabel}</span>
                          </span>
                          <span className="project-meta-item is-threads">
                            <MessageSquare size={11} aria-hidden="true" />
                            <span>{count === 0 ? "No threads" : plural(count, "thread")}</span>
                          </span>
                          {remoteLabel !== undefined && (
                            <span className="project-meta-item is-remote" title={gitRow.text}>
                              <GitBranch size={11} aria-hidden="true" />
                              <span>{remoteLabel}</span>
                            </span>
                          )}
                          {folderCount > 0 && (
                            <span className="project-meta-item is-folders">
                              <FolderPlus size={11} aria-hidden="true" />
                              <span>+{plural(folderCount, "folder")}</span>
                            </span>
                          )}
                          {project.browserSignIns === true && (
                            <span className="project-meta-item is-signins">
                              <KeyRound size={11} aria-hidden="true" />
                              <span>Saved sign-ins</span>
                            </span>
                          )}
                        </span>
                      </span>
                    </button>
                    <span className="entry-actions project-compact-actions">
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
                  {isOpen && hasDrawerContent && (
                    <div className="project-compact-drawer">
                      {needsHostConfirm && <ProjectGitLine project={project} records={hosts.records} onChanged={hosts.reload} />}
                      {project.remote === undefined && <ProjectFolders project={project} />}
                      {project.remote === undefined && <ProjectSignIns project={project} />}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Section>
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

function ProjectServiceMark({ service, title }: { readonly service?: string | undefined; readonly title: string }) {
  return (
    <span className="project-service" title={title} aria-label={title}>
      {service === "github" ? (
        <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
        </svg>
      ) : service === "gitlab" ? (
        <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M15.97 9.058 15.08 6.32l-1.766-5.43a.453.453 0 0 0-.862 0L10.686 6.32H5.314L3.548.89a.453.453 0 0 0-.862 0L.92 6.32.03 9.058a.91.91 0 0 0 .33 1.016L8 15.62l7.64-5.546a.91.91 0 0 0 .33-1.016Z" />
        </svg>
      ) : (
        <GitBranch size={12} aria-hidden="true" />
      )}
    </span>
  )
}
