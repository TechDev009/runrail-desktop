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

/** A grouped settings card block with an optional heading above it. */
export function Section({
  id,
  title,
  count,
  hint,
  actions,
  children,
}: {
  readonly id?: string
  readonly title?: ReactNode
  readonly count?: number
  readonly hint?: ReactNode
  readonly actions?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <section className="settings-section" {...(id === undefined ? {} : { "data-setting": id })}>
      {(title !== undefined || actions !== undefined) && (
        <div className="settings-section-head">
          <h3>
            <span>{title}</span>
            {count !== undefined && <span className="settings-pill is-count">{count}</span>}
          </h3>
          {actions}
        </div>
      )}
      {hint !== undefined && <p className="settings-section-hint">{hint}</p>}
      <div className="settings-card">{children}</div>
    </section>
  )
}

/** A section's own heading and lead line. */
export function Head({ title, lead, actions }: { readonly title: string; readonly lead?: ReactNode; readonly actions?: ReactNode }) {
  return (
    <>
      {actions === undefined ? (
        <h2>{title}</h2>
      ) : (
        <div className="settings-head-row">
          <h2>{title}</h2>
          <div className="settings-head-actions">{actions}</div>
        </div>
      )}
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
