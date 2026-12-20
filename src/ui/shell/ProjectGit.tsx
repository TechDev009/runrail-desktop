import { FolderX, GitBranch } from "lucide-react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { systemRpc } from "../../app/connections"
import { rereadRemotes } from "../../app/gitBar"
import { projectGitRow } from "../../app/gitHosts"
import type { Project } from "../../app/persist"
import { rereadProjectsOn } from "../../app/projectGit"
import { toast, useApp } from "../../app/store"
import { toHostError } from "../../host"
import { CodeHostListSchema, CodeHostStatusSchema, parseOr, type CodeHostRecord, type CodeHostStatus, type GitService } from "../../protocol/schemas"
import { Button, Segmented, Toggle } from "../common"

/**
 * Git host identification per project (Settings → Projects drawer) and host-level GitHub CLI
 * settings (Settings → Agent → Commands and git). Runrail never runs `gh auth login` and never
 * sees gh's token.
 */

const SERVICE_OPTIONS: readonly { readonly value: GitService; readonly label: string }[] = [
  { value: "github", label: "GitHub" },
  { value: "gitlab", label: "GitLab" },
  { value: "bitbucket", label: "Bitbucket" },
  { value: "unknown", label: "Other" },
]

/** The person's answers per host, which every project row reads. */
export function useCodeHostRecords(): { readonly records: readonly CodeHostRecord[]; readonly problem?: string; readonly reload: () => void } {
  const [records, setRecords] = useState<readonly CodeHostRecord[]>([])
  const [problem, setProblem] = useState<string | undefined>()
  const reload = useCallback(() => {
    systemRpc("codehost.list")
      .then((value) => {
        const listing = parseOr(CodeHostListSchema, value)
        setRecords(listing?.hosts ?? [])
        setProblem(listing === undefined ? "The engine returned a host list this app cannot read." : listing.problem === "CODEHOST_STORE_INVALID" ? "The saved git host answers could not be read; the next change replaces them." : undefined)
      })
      .catch((error: unknown) => setProblem(toHostError(error).message))
  }, [])
  useEffect(reload, [reload])
  return { records, ...(problem === undefined ? {} : { problem }), reload }
}

function GithubCliHostRow({ host, connected, onChanged }: { readonly host: string; readonly connected: boolean; readonly onChanged: () => void }) {
  const [saving, setSaving] = useState(false)
  const [cli, setCli] = useState<CodeHostStatus | "checking" | undefined>()

  // A connected host says who gh is signed in as; asking runs `gh api user`, which reads only the login.
  useEffect(() => {
    if (!connected) return
    let live = true
    systemRpc("codehost.status", { host })
      .then((value) => live && setCli(parseOr(CodeHostStatusSchema, value)))
      .catch(() => live && setCli(undefined))
    return () => {
      live = false
    }
  }, [connected, host])

  const switchCli = async (on: boolean): Promise<void> => {
    setSaving(true)
    try {
      if (!on) {
        await systemRpc("codehost.disconnect", { host })
        setCli(undefined)
        onChanged()
        return
      }
      setCli("checking")
      const status = parseOr(CodeHostStatusSchema, await systemRpc("codehost.status", { host }))
      setCli(status)
      if (status?.state !== "ready") return
      await systemRpc("codehost.connect", { host, via: "gh" })
      toast("success", `Pull requests on ${host} use the GitHub CLI, signed in as ${status.login ?? "you"}`)
      onChanged()
    } catch (error) {
      setCli(undefined)
      toast("error", toHostError(error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="setting-row">
      <div className="setting-text">
        <div className="setting-label">{host === "github.com" ? "GitHub CLI for pull requests" : `GitHub CLI (${host})`}</div>
        <div className="setting-hint">
          {cliText(cli, connected)}. Applies to every project on {host}.
        </div>
      </div>
      <div className="setting-control">
        <Toggle checked={connected} disabled={saving} label={`Use the GitHub CLI for pull requests on ${host}`} onChange={(value) => void switchCli(value)} />
      </div>
    </div>
  )
}

/** Host-level GitHub CLI toggle(s) rendered once under Settings → Agent → Commands and git. */
export function GithubCliSettings() {
  const projects = useApp((state) => state.projects)
  const { records, problem, reload } = useCodeHostRecords()
  const hosts = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const project of projects) {
      const row = projectGitRow(project, records)
      if (row.host !== undefined && row.githubCli !== undefined) {
        map.set(row.host, row.githubCli.enabled === true)
      }
    }
    for (const record of records) {
      if (record.service === "github" && !map.has(record.host)) {
        map.set(record.host, record.auth === "gh")
      }
    }
    if (map.size === 0) {
      const gh = records.find((record) => record.host === "github.com")
      map.set("github.com", gh?.auth === "gh")
    }
    return [...map.entries()]
  }, [projects, records])

  return (
    <div data-setting="project-git">
      {hosts.map(([host, connected]) => (
        <GithubCliHostRow key={host} host={host} connected={connected} onChanged={reload} />
      ))}
      {problem !== undefined && <p className="setting-hint is-error">{problem}</p>}
    </div>
  )
}

export function ProjectGitLine({ project, records, onChanged }: { readonly project: Project; readonly records: readonly CodeHostRecord[]; readonly onChanged: () => void }) {
  const row = projectGitRow(project, records)
  const host = row.host
  const [saving, setSaving] = useState(false)
  const [changing, setChanging] = useState(false)

  if (host === undefined)
    return (
      <div className="project-row project-git-line">
        <span className="project-row-label">
          {row.git ? <GitBranch size={12} aria-hidden="true" /> : <FolderX size={12} aria-hidden="true" />}
          <span>{row.text}</span>
        </span>
      </div>
    )

  const answer = async (service: GitService): Promise<void> => {
    setSaving(true)
    try {
      await systemRpc("codehost.set", { host, service })
      setChanging(false)
      onChanged()
      await rereadProjectsOn(host)
      rereadRemotes()
    } catch (error) {
      toast("error", `Could not save: ${toHostError(error).message}`)
    } finally {
      setSaving(false)
    }
  }

  const asking = row.answer === "ask" || changing
  return (
    <div className="project-git">
      <div className="project-row project-git-line">
        <span className="project-row-label">
          <GitBranch size={12} aria-hidden="true" />
          <span>{row.text}</span>
          {row.fork !== undefined && <span className="muted">· fork of {row.fork}</span>}
        </span>
        {(row.answer === "ask" && row.guess !== undefined) || (row.answer === "change" && !changing) ? (
          <span className="project-row-actions">
            {row.answer === "ask" && row.guess !== undefined && (
              <Button size="sm" disabled={saving} onClick={() => row.guess !== undefined && void answer(row.guess)}>
                Confirm
              </Button>
            )}
            {row.answer === "change" && !changing && (
              <Button size="sm" onClick={() => setChanging(true)}>
                Change
              </Button>
            )}
          </span>
        ) : null}
      </div>
      {asking && row.service !== undefined && <Segmented size="sm" label={`Service for ${host}`} value={row.service} disabled={saving} options={SERVICE_OPTIONS} onChange={(value) => void answer(value)} />}
    </div>
  )
}

function cliText(cli: CodeHostStatus | "checking" | undefined, connected: boolean): string {
  if (cli === "checking") return "Checking the GitHub CLI…"
  if (cli?.state === "missing") return "Install the GitHub CLI (gh) first"
  if (cli?.state === "signed-out") return "GitHub CLI is not signed in. Run gh auth login in a terminal, then turn this on"
  if (cli?.state === "ready") return connected ? `Signed in as ${cli.login ?? "you"}` : `Signed in as ${cli.login ?? "you"}; turn on to use it for pull requests`
  return connected ? "Pull requests use your GitHub CLI sign-in" : "Use your local gh CLI sign-in for pull requests"
}
