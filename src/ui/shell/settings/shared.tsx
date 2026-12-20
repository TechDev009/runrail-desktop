import type { ReactNode } from "react"
import { useShallow } from "zustand/react/shallow"
import type { Prefs } from "../../../app/persist"
import { useApp } from "../../../app/store"

/** Text boxes holding changes not saved yet; leaving Settings asks first. */
export const unsavedEditors = new Set<string>()

export function Row({ id, label, hint, children }: { readonly id?: string; readonly label: string; readonly hint?: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="setting-row" {...(id === undefined ? {} : { "data-setting": id })}>
      <div className="setting-text">
        <div className="setting-label">{label}</div>
        {hint !== undefined && <div className="setting-hint">{hint}</div>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  )
}

/** A section's own heading and lead line. */
export function Head({ title, lead }: { readonly title: string; readonly lead?: ReactNode }) {
  return (
    <>
      <h2>{title}</h2>
      {lead !== undefined && <p className="settings-lead">{lead}</p>}
    </>
  )
}

export function usePrefs(): Prefs {
  return useApp(useShallow((state) => state.prefs))
}

/** The project Settings speaks about when a section is per project: the open one, else the first. */
export function useSettingsProject(): { readonly id: string; readonly name: string; readonly path: string } | undefined {
  return useApp(useShallow((state) => {
    const project = state.projects.find((item) => item.id === (state.layout.activeProjectId ?? state.projects[0]?.id))
    return project === undefined ? undefined : { id: project.id, name: project.name, path: project.path }
  }))
}
