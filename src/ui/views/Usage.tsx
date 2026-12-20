import { Trash2 } from "lucide-react"
import { useMemo, useState } from "react"
import { confirmAction } from "../../app/actions"
import { setPlanLimits } from "../../app/planUsage"
import { useApp } from "../../app/store"
import { clearUsageHistory, setUsageEnabled, usageDayKey, usageSummary, type UsageRange } from "../../app/usageHistory"
import { plural } from "../../lib/format"
import { Button, cx, Segmented, Toggle } from "../common"
import { PlanLimitsDashboard } from "../thread/PlanUsage"

type Range = "7" | "30" | "90" | "365" | "all"

const RANGE_OPTIONS: readonly { readonly value: Range; readonly label: string }[] = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
  { value: "90", label: "90d" },
  { value: "365", label: "1y" },
  { value: "all", label: "All" },
]

function rangeBounds(range: Range): UsageRange {
  if (range === "all") return {}
  const days = Number(range)
  const now = new Date()
  now.setHours(0, 0, 0, 0)
  const from = new Date(now)
  from.setDate(from.getDate() - (days - 1))
  return { from: usageDayKey(from.getTime()), to: usageDayKey(now.getTime()) }
}

function hourLabel(hour: number): string {
  const suffix = hour < 12 ? "AM" : "PM"
  const value = hour % 12 === 0 ? 12 : hour % 12
  return `${String(value)} ${suffix}`
}

function dayLabel(day: string): string {
  const date = new Date(`${day}T12:00:00`)
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

function Card({ label, value, hint }: { readonly label: string; readonly value: string; readonly hint?: string }) {
  return (
    <div className="usage-card">
      <span className="usage-card-label">{label}</span>
      <strong className="usage-card-value">{value}</strong>
      {hint !== undefined && <span className="usage-card-hint">{hint}</span>}
    </div>
  )
}

export function UsageView() {
  const history = useApp((state) => state.usageHistory)
  const [range, setRange] = useState<Range>("30")
  const bounds = useMemo(() => rangeBounds(range), [range])
  const summary = useMemo(() => usageSummary(history, bounds), [history, bounds])
  const days = useMemo(() => {
    const filtered = history.days.filter((day) => (bounds.from === undefined || day.day >= bounds.from) && (bounds.to === undefined || day.day <= bounds.to))
    return filtered.slice(-14)
  }, [history.days, bounds])
  const maxTurns = useMemo(() => Math.max(1, ...days.map((day) => day.turns)), [days])
  const totalModelTurns = useMemo(() => summary.models.reduce((sum, item) => sum + item.turns, 0), [summary.models])

  const enable = (on: boolean): void => {
    setUsageEnabled(on)
  }

  return (
    <main className="view usage" aria-label="Usage">
      <header className="view-header" data-tauri-drag-region>
        <div className="pane-toolbar-spacer" data-tauri-drag-region />
      </header>
      <div className="usage-scroll">
        <div className="usage-page">
          <header className="usage-head">
            <div className="usage-head-top">
              <div className="settings-title-wrap">
                <h1>Usage</h1>
                <span className={cx("settings-pill", history.enabled ? "is-ok" : "is-off")}>{history.enabled ? "Recording" : "Paused"}</span>
              </div>
              <div className="usage-head-actions">
                {history.enabled && history.days.length > 0 && (
                  <Button
                    size="sm"
                    icon={<Trash2 size={13} />}
                    onClick={() =>
                      confirmAction({
                        title: "Clear usage history?",
                        body: "This removes the local activity summaries saved on this computer.",
                        confirm: "Clear history",
                        danger: true,
                        onConfirm: clearUsageHistory,
                      })
                    }
                  >
                    Clear
                  </Button>
                )}
                <Toggle label="Store local usage history" checked={history.enabled} onChange={enable} />
              </div>
            </div>
            <p className="usage-lead">Live plan limits and local activity summaries. Everything stays on this computer and is never sent anywhere.</p>
          </header>

          <section className="usage-section" aria-label="Plan limits">
            <div className="usage-section-head">
              <h2>Plan limits</h2>
            </div>
            <PlanLimitsDashboard onEnable={() => setPlanLimits(true)} />
          </section>

          <section className="usage-section" aria-label="Local activity">
            <div className="usage-section-head">
              <h2>Local activity</h2>
              {history.enabled && <Segmented label="Date range" value={range} onChange={setRange} options={RANGE_OPTIONS} />}
            </div>

            {!history.enabled ? (
              <div className="usage-empty">
                <h3>Local usage history is off</h3>
                <p>Turn it on to count future messages, turns, active days, and model selections. Existing sessions are not backfilled.</p>
                <Button size="sm" variant="primary" onClick={() => enable(true)}>
                  Turn on local history
                </Button>
              </div>
            ) : (
              <>
                <div className="usage-cards" aria-label="Usage summary">
                  <Card label="Messages" value={summary.messages.toLocaleString("en-US")} />
                  <Card label="Agent turns" value={summary.turns.toLocaleString("en-US")} />
                  <Card label="Active days" value={String(summary.activeDays)} />
                  <Card label="Streak" value={`${String(summary.currentStreak)}d`} hint={`Best ${String(summary.longestStreak)}d`} />
                  <Card label="Peak hour" value={summary.peakHours.length === 0 ? "—" : hourLabel(summary.peakHours[0]!)} hint={summary.peakHours.length > 1 ? `+${String(summary.peakHours.length - 1)} tied` : "local time"} />
                </div>

                <div className="usage-split">
                  <div className="usage-panel">
                    <div className="usage-panel-head">
                      <h3>By model</h3>
                      {summary.models.length > 0 && <span className="settings-pill is-count">{summary.models.length}</span>}
                    </div>
                    {summary.models.length === 0 ? (
                      <p className="usage-muted">No model selections recorded in this range.</p>
                    ) : (
                      <div className="usage-models" role="list">
                        {summary.models.map((model) => {
                          const share = totalModelTurns === 0 ? 0 : Math.round((model.turns / totalModelTurns) * 100)
                          return (
                            <div key={model.key} className="usage-model-item" role="listitem">
                              <div className="usage-model-row">
                                <span className="usage-model-name" title={model.key}>
                                  {model.key}
                                </span>
                                <span className="usage-model-meta">
                                  <strong>{plural(model.turns, "turn")}</strong>
                                  <span className="settings-pill is-count">{share}%</span>
                                </span>
                              </div>
                              <div className="usage-share-track" aria-hidden="true">
                                <div className="usage-share-fill" style={{ width: `${String(Math.max(2, share))}%` }} />
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  <div className="usage-panel">
                    <div className="usage-panel-head">
                      <h3>Recent activity</h3>
                      {days.length > 0 && <span className="settings-pill">{plural(days.length, "day")}</span>}
                    </div>
                    {days.length === 0 ? (
                      <p className="usage-muted">No activity in this range.</p>
                    ) : (
                      <>
                        <div className="usage-bars" aria-label="Daily turns chart">
                          {days.map((day) => {
                            const height = Math.max(8, Math.round((day.turns / maxTurns) * 100))
                            return (
                              <div key={day.day} className="usage-bar-col" title={`${dayLabel(day.day)}: ${plural(day.turns, "turn")}, ${plural(day.messages, "message")}`}>
                                <div className="usage-bar-fill" style={{ height: `${String(height)}%` }} />
                              </div>
                            )
                          })}
                        </div>
                        <div className="usage-bars-axis" aria-hidden="true">
                          <span>{dayLabel(days[0]!.day)}</span>
                          <span>{dayLabel(days[days.length - 1]!.day)}</span>
                        </div>
                        <div className="usage-table-wrap">
                          <table className="usage-table">
                            <caption className="sr-only">Recent activity by local day</caption>
                            <thead>
                              <tr>
                                <th scope="col">Day</th>
                                <th scope="col">Messages</th>
                                <th scope="col">Turns</th>
                                <th scope="col">Active hours</th>
                              </tr>
                            </thead>
                            <tbody>
                              {[...days].reverse().map((day) => (
                                <tr key={day.day}>
                                  <th scope="row">{dayLabel(day.day)}</th>
                                  <td>{day.messages}</td>
                                  <td>{day.turns}</td>
                                  <td>{day.activeHours.length === 0 ? "—" : day.activeHours.map(hourLabel).join(", ")}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                <p className="usage-foot">Stored locally for up to 36 months. Prompts, transcripts, files, paths, credentials, and account details are never recorded. Token totals will appear once the engine reports durable per-turn usage.</p>
              </>
            )}
          </section>
        </div>
      </div>
    </main>
  )
}
