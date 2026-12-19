import { ChevronsUpDown, Folder, FolderGit2 } from "lucide-react"
import { openDialog } from "../../app/actions"
import type { Project } from "../../app/persist"
import { Select } from "../common"

const ADD_PROJECT = "__add_project__"

/** The project a place works on, said once and in full under its title; always interactive so users can switch or add projects. */
export function ProjectPicker({ projects, value, onChange, title }: { readonly projects: readonly Project[]; readonly value: string; readonly onChange: (projectId: string) => void; readonly title?: string }) {
  const current = projects.find((project) => project.id === value)
  if (current === undefined) return null
  const Icon = current.git ? FolderGit2 : Folder
  return (
    <label className="agents-project-row" title={title}>
      <Icon size={14} aria-hidden />
      <Select
        plain
        className="agents-project-select"
        label="Project"
        value={value}
        onChange={(next) => {
          if (next === ADD_PROJECT) openDialog({ kind: "create-project" })
          else onChange(next)
        }}
      >
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
        <option value={ADD_PROJECT}>+ Add project…</option>
      </Select>
      <ChevronsUpDown size={12} className="agents-project-chevron" aria-hidden />
    </label>
  )
}
