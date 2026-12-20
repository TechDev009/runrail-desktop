import { Download, FolderOpen } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import { reveal } from "../../../app/actions"
import { restartEngines } from "../../../app/engines"
import { OTHER_TOOL_LABELS, withImported } from "../../../app/otherTools"
import { MAX_INSTRUCTIONS } from "../../../app/persist"
import { useWords } from "../../../app/platformWords"
import { setPrefs, toast, useApp } from "../../../app/store"
import { getHost, toHostError, type FoundInstructions, type ProjectInstructions } from "../../../host"
import { Button, cx, Menu, Segmented, Spinner } from "../../common"
import { unsavedEditors, useSettingsProject } from "./shared"

/** The engine reads at most this much of a context file. */
const MAX_PROJECT_INSTRUCTIONS = 256 * 1024

function TextEditor({ id, label, badge, meta, hint, value, max, placeholder, saving = false, onSave, extra, sources = [] }: { readonly id: string; readonly label: string; readonly badge: ReactNode; readonly meta?: ReactNode; readonly hint: ReactNode; readonly value: string; readonly max: number; readonly placeholder: string; readonly saving?: boolean; readonly onSave: (text: string) => void; readonly extra?: ReactNode; readonly sources?: readonly FoundInstructions[] }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const changed = draft !== value
  useEffect(() => {
    if (changed) unsavedEditors.add(id)
    else unsavedEditors.delete(id)
    return () => void unsavedEditors.delete(id)
  }, [changed, id])
  return (
    <div className="instructions-card" data-setting={id}>
      <div className="instructions-bar">
        <div className="instructions-bar-meta">
          {badge}
          {meta}
        </div>
        <div className="instructions-bar-actions">
          {sources.length > 0 && (
            <Menu
              align="end"
              width={320}
              items={[
                { heading: "Add the text from", id: "heading" },
                ...sources.map((source) => ({
                  id: source.place,
                  label: OTHER_TOOL_LABELS[source.tool],
                  hint: source.place,
                  onSelect: () => setDraft((current) => withImported(current, source.text).slice(0, max)),
                })),
              ]}
              trigger={({ toggle, ref, open }) => (
                <Button ref={ref} size="sm" icon={<Download size={12} />} className={cx(open && "is-active")} onClick={toggle}>
                  Import from…
                </Button>
              )}
            />
          )}
          {extra}
        </div>
      </div>
      <textarea
        className="textarea instructions-editor"
        value={draft}
        maxLength={max}
        rows={14}
        spellCheck={false}
        placeholder={placeholder}
        aria-label={label}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "s" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            if (changed) onSave(draft)
          }
        }}
      />
      <div className="instructions-foot">
        <span className="instructions-count">
          {draft.length.toLocaleString()} / {max.toLocaleString()}
        </span>
        {changed && <span className="instructions-unsaved">Unsaved changes</span>}
        <span className="instructions-spacer" />
        <Button size="sm" disabled={!changed || saving} onClick={() => setDraft(value)}>
          Discard
        </Button>
        <Button size="sm" variant="primary" disabled={!changed} loading={saving} kbd="mod+s" onClick={() => onSave(draft)}>
          Save
        </Button>
      </div>
      {hint !== undefined && (
        <div className="instructions-foot">
          <span className="setting-hint">{hint}</span>
        </div>
      )}
    </div>
  )
}

/**
 * One editor for the two places instructions live, as Codex, Claude Code, and Pi keep them too:
 * text every project gets (Runrail keeps it), and the open project's own AGENTS.md.
 */
export function InstructionsSection() {
  const saved = useApp((state) => state.prefs.instructions ?? "")
  const project = useSettingsProject()
  const [scope, setScope] = useState<"all" | "project">("all")
  const [found, setFound] = useState<readonly FoundInstructions[]>([])
  useEffect(() => {
    let live = true
    getHost()
      .otherToolsScan(project?.path)
      .then((result) => live && setFound(result.instructions))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [project?.path])
  const shown = project === undefined ? "all" : scope
  return (
    <div className="settings-page">
      <div className="settings-head-row" data-setting="instructions-scope">
        <h2>Instructions</h2>
        <div className="settings-head-actions">
          <Segmented
            label="Applies to"
            value={shown}
            disabled={project === undefined}
            onChange={setScope}
            options={[
              { value: "all", label: "All projects" },
              { value: "project", label: project === undefined ? "This project" : project.name, title: project === undefined ? "Open a project first" : `Saved as AGENTS.md in ${project.name}` },
            ]}
          />
        </div>
      </div>
      <p className="settings-lead">
        {shown === "all" ? "Applied to every thread across all projects (Runrail, Claude Code, and Codex)." : `Applied to threads in ${project?.name ?? "this project"} after global instructions.`}
      </p>
      {shown === "all" || project === undefined ? (
        <TextEditor
          key="all"
          id="global-instructions"
          label="Instructions for all projects"
          badge={<span className="settings-pill">Global · Runrail</span>}
          hint="Plain text or Markdown. Running agents pick up changes after their current turn."
          value={saved}
          max={MAX_INSTRUCTIONS}
          placeholder={"Prefer small, reviewable changes.\nRun the tests before saying a change works."}
          sources={found.filter((item) => item.scope === "global")}
          onSave={(text) => {
            setPrefs({ instructions: text })
            restartEngines()
            toast("success", "Instructions saved")
          }}
        />
      ) : (
        <ProjectInstructionsEditor key={project.id} project={project} sources={found.filter((item) => item.scope === "project")} />
      )}
    </div>
  )
}

function ProjectInstructionsEditor({ project, sources }: { readonly project: { readonly id: string; readonly name: string; readonly path: string }; readonly sources: readonly FoundInstructions[] }) {
  const words = useWords()
  const [file, setFile] = useState<ProjectInstructions | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let live = true
    getHost()
      .instructionsRead(project.path)
      .then((value) => live && setFile(value))
      .catch((caught: unknown) => live && setError(toHostError(caught).message))
    return () => {
      live = false
    }
  }, [project.path])
  if (error !== undefined && file === undefined) return <p className="setting-hint is-error" data-setting="project-instructions">AGENTS.md in {project.name}: {error}</p>
  if (file === undefined)
    return (
      <div className="pane-loading" data-setting="project-instructions">
        <Spinner size={12} /> Reading AGENTS.md…
      </div>
    )
  return (
    <TextEditor
      id="project-instructions"
      label={`Instructions for ${project.name}`}
      badge={<span className="settings-pill is-mono">AGENTS.md</span>}
      meta={
        <>
          {!file.exists && <span className="settings-pill">Not created yet</span>}
          {file.claudeFile && <span className="settings-pill is-mono">+ CLAUDE.md</span>}
        </>
      }
      hint={
        <>
          Saved in {project.name}, read by Runrail, Codex, and other agents.{file.claudeFile ? " Both AGENTS.md and CLAUDE.md are loaded." : ""}
          {error !== undefined && <span className="is-error"> {error}</span>}
        </>
      }
      value={file.text}
      max={MAX_PROJECT_INSTRUCTIONS}
      placeholder={"## Commands\n- Test: bun test\n\n## Conventions\n- ..."}
      saving={saving}
      sources={sources}
      extra={
        file.exists ? (
          <Button size="sm" icon={<FolderOpen size={12} />} onClick={() => void reveal(project.path, "AGENTS.md")}>
            {words.showIn}
          </Button>
        ) : undefined
      }
      onSave={(text) => {
        setSaving(true)
        setError(undefined)
        getHost()
          .instructionsWrite(project.path, text)
          .then((value) => {
            setFile(value)
            restartEngines(project.id)
            toast("success", `AGENTS.md saved in ${project.name}`)
          })
          .catch((caught: unknown) => setError(toHostError(caught).message))
          .finally(() => setSaving(false))
      }}
    />
  )
}
