import { ArrowLeftRight, Copy, Plus, Server, Trash } from "lucide-react"
import { useEffect, useState } from "react"
import { useWords } from "../../app/platformWords"
import { addRemoteForward, checkRemote, loadRemotes, removeRemote, removeRemoteForward, saveRemote, useRemotes } from "../../app/remotes"
import { toast, useApp } from "../../app/store"
import { getHost, toHostError, type RemoteForward, type RemoteMachine } from "../../host"
import { Button, IconButton } from "../common"

/**
 * Remote machines: a project can live on a machine the person reaches with `ssh`.
 * Runrail uses their own SSH settings and keys and never reads them; a thread there runs on the
 * coding tools signed in on that machine, since keys on this Mac never leave it.
 */
export function RemoteMachines() {
  const words = useWords()
  const { machines, forwards, loaded, error } = useRemotes()
  const projects = useApp((state) => state.projects)
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    void loadRemotes()
  }, [])
  return (
    <div className="remote-machines" data-setting="remote-machines">
      <div className="settings-head-row">
        <h3>Remote machines</h3>
        {!adding && (
          <Button size="sm" icon={<Plus size={14} />} onClick={() => setAdding(true)}>
            Add machine
          </Button>
        )}
      </div>
      <p className="setting-hint">
        A project can live on another machine you reach with ssh. Runrail connects with your own SSH settings and keys, starts its engine there, and the agent works on that machine. Keys for AI providers stay on this {words.computer}, so a thread there runs on Claude Code or Codex signed in on that machine.
      </p>
      {adding && <MachineForm onDone={() => setAdding(false)} />}
      {error !== undefined && <p className="setting-hint is-error">{error}</p>}
      {loaded && machines.length > 0 && (
        <ul className="settings-list">
          {machines.map((machine) => (
            <MachineRow
              key={machine.id}
              machine={machine}
              used={projects.filter((project) => project.remote?.id === machine.id).length}
              forwards={forwards.filter((forward) => forward.remoteId === machine.id)}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

function MachineRow({ machine, used, forwards }: { readonly machine: RemoteMachine; readonly used: number; readonly forwards: readonly RemoteForward[] }) {
  const [checking, setChecking] = useState(false)
  const [forwarding, setForwarding] = useState(false)
  const [status, setStatus] = useState<string>()
  const check = async (): Promise<void> => {
    setChecking(true)
    setStatus(undefined)
    try {
      const answer = await checkRemote(machine.id)
      setStatus(`Reached; Runrail ${answer.version ?? "answered"} there.`)
    } catch (failure) {
      setStatus(toHostError(failure).message)
    } finally {
      setChecking(false)
    }
  }
  return (
    <li className="settings-list-row" data-setting={`remote-${machine.id}`} style={{ flexWrap: "wrap", rowGap: 8 }}>
      <Server size={14} className="muted" />
      <span className="settings-list-text">
        <span className="settings-list-title">{machine.host}</span>
        <span className="settings-list-hint">
          {machine.engine ?? "runrail"} · {used === 0 ? "no projects" : used === 1 ? "1 project" : `${String(used)} projects`}
          {forwards.length > 0 && ` · ${String(forwards.length)} forward${forwards.length === 1 ? "" : "s"}`}
          {status !== undefined && ` · ${status}`}
        </span>
      </span>
      <Button size="sm" icon={<ArrowLeftRight size={13} />} onClick={() => setForwarding((open) => !open)}>
        {forwarding ? "Hide ports" : "Ports"}
      </Button>
      <Button size="sm" loading={checking} disabled={checking} onClick={() => void check()}>
        Check
      </Button>
      <IconButton
        label={used > 0 ? `Remove ${machine.host}'s projects first` : `Remove ${machine.host}`}
        size="sm"
        disabled={used > 0}
        onClick={() => void removeRemote(machine.id).catch((failure: unknown) => toast("error", toHostError(failure).message))}
      >
        <Trash size={14} />
      </IconButton>
      {(forwarding || forwards.length > 0) && <PortForwardsPanel machine={machine} forwards={forwards} />}
    </li>
  )
}

function PortForwardsPanel({ machine, forwards }: { readonly machine: RemoteMachine; readonly forwards: readonly RemoteForward[] }) {
  const [remotePort, setRemotePort] = useState("")
  const [localPort, setLocalPort] = useState("")
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string>()

  const submit = async (): Promise<void> => {
    const parsedRemote = Number(remotePort.trim())
    const parsedLocal = localPort.trim().length === 0 ? undefined : Number(localPort.trim())
    if (!Number.isInteger(parsedRemote) || parsedRemote < 1 || parsedRemote > 65535) {
      setError("Enter a remote port between 1 and 65535.")
      return
    }
    if (parsedLocal !== undefined && (!Number.isInteger(parsedLocal) || parsedLocal < 1 || parsedLocal > 65535)) {
      setError("Enter a local port between 1 and 65535, or leave blank.")
      return
    }
    setAdding(true)
    setError(undefined)
    try {
      await addRemoteForward({
        remoteId: machine.id,
        remotePort: parsedRemote,
        ...(parsedLocal === undefined ? {} : { localPort: parsedLocal }),
      })
      setRemotePort("")
      setLocalPort("")
    } catch (failure) {
      setError(toHostError(failure).message)
    } finally {
      setAdding(false)
    }
  }

  const copyLocalUrl = async (port: number): Promise<void> => {
    const url = `http://127.0.0.1:${String(port)}`
    try {
      await navigator.clipboard.writeText(url)
      toast("success", `Copied ${url}`)
    } catch {
      toast("error", `Copy failed; open ${url}`)
    }
  }

  return (
    <div className="remote-forwards" style={{ width: "100%", paddingLeft: 24, display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <input
          className="input input-sm"
          style={{ width: 112 }}
          inputMode="numeric"
          placeholder="Remote port"
          aria-label={`Remote port on ${machine.host}`}
          value={remotePort}
          onChange={(event) => setRemotePort(event.target.value)}
        />
        <input
          className="input input-sm"
          style={{ width: 128 }}
          inputMode="numeric"
          placeholder="Local (optional)"
          aria-label={`Local port for ${machine.host}`}
          value={localPort}
          onChange={(event) => setLocalPort(event.target.value)}
        />
        <Button size="sm" loading={adding} disabled={adding || remotePort.trim().length === 0} onClick={() => void submit()}>
          Forward
        </Button>
      </div>
      {error !== undefined && <span className="setting-hint is-error">{error}</span>}
      {forwards.length > 0 && (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          {forwards.map((forward) => (
            <li key={forward.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
              <code style={{ flex: 1 }}>
                127.0.0.1:{String(forward.localPort)} → {forward.host}:{String(forward.remotePort)}
              </code>
              <IconButton label={`Copy http://127.0.0.1:${String(forward.localPort)}`} size="sm" onClick={() => void copyLocalUrl(forward.localPort)}>
                <Copy size={13} />
              </IconButton>
              <IconButton
                label={`Stop forwarding port ${String(forward.remotePort)}`}
                size="sm"
                onClick={() => void removeRemoteForward(forward.id).catch((failure: unknown) => toast("error", toHostError(failure).message))}
              >
                <Trash size={13} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** A new machine: a host as ssh takes it, and how its shell starts Runrail when not on its PATH. */
export function MachineForm({ onDone }: { readonly onDone: (machine?: RemoteMachine) => void }) {
  const [host, setHost] = useState("")
  const [engine, setEngine] = useState("")
  const [aliases, setAliases] = useState<readonly string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    void getHost()
      .sshHosts()
      .then(setAliases, () => setAliases([]))
  }, [])
  const save = async (): Promise<void> => {
    setSaving(true)
    setError(undefined)
    try {
      const saved = await saveRemote({ host, ...(engine.trim().length === 0 ? {} : { engine }) })
      onDone(saved)
    } catch (failure) {
      const problem = toHostError(failure)
      if (problem.code !== "REMOTE_DECLINED") setError(problem.message)
    } finally {
      setSaving(false)
    }
  }
  // Not a form: it also sits inside the Create project dialog's form.
  return (
    <div
      className="remote-form"
      role="group"
      aria-label="Add a remote machine"
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
          event.preventDefault()
          event.stopPropagation()
          if (host.trim().length > 0 && !saving) void save()
        }
      }}
    >
      <label className="field">
        <span className="field-label">Host</span>
        <input className="input input-sm" list="ssh-hosts" value={host} placeholder="dev-box, or you@server.example.com" autoComplete="off" spellCheck={false} maxLength={253} data-autofocus="" onChange={(event) => setHost(event.target.value)} />
        <datalist id="ssh-hosts">
          {aliases.map((alias) => (
            <option key={alias} value={alias} />
          ))}
        </datalist>
      </label>
      <label className="field">
        <span className="field-label">Engine command</span>
        <input className="input input-sm" value={engine} placeholder="runrail" autoComplete="off" spellCheck={false} maxLength={300} onChange={(event) => setEngine(event.target.value)} />
        <span className="setting-hint">Only if runrail is not on that machine's PATH, such as ~/.bun/bin/runrail.</span>
      </label>
      {error !== undefined && <div className="form-error">{error}</div>}
      <div className="remote-form-actions">
        <Button size="sm" onClick={() => onDone()}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" loading={saving} disabled={saving || host.trim().length === 0} onClick={() => void save()}>
          Add machine
        </Button>
      </div>
    </div>
  )
}
