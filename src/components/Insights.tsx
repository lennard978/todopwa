import { useId, useMemo, useState, type ReactNode } from "react";
import { change, comparisonPeriod, presets, rate, resolvePeriod, summarizeInsights,
  type InsightsData, type InsightsScope, type Preset } from "../insights";
import { useLocalClock } from "../smart-views";
import { priorityLabels } from "../task-details";
import type { LegacyTask } from "../types";
import { workspaceHref } from "../workspaces";

const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const displayRate = (value: number | null) => value === null ? "Unavailable" : `${percent.format(value)}%`;

function Panel({ title, children }: { title: string; children: ReactNode }) {
  const heading = useId();
  return <section className="dashboard-panel insights-panel" aria-labelledby={heading}>
    <h2 id={heading}>{title}</h2>{children}
  </section>;
}

function Counts({ items }: { items: ReadonlyArray<readonly [string, ReactNode]> }) {
  return <dl className="insights-counts">{items.map(([label, value]) => <div key={label}>
    <dt>{label}</dt><dd>{value}</dd>
  </div>)}</dl>;
}

function Bars({ rows, maximum }: { rows: { label: string; count: number }[]; maximum?: number }) {
  const max = maximum ?? rows.reduce((largest, { count }) => Math.max(largest, count), 0);
  return <ul className="insights-bars">{rows.map(({ label, count }) => <li key={label}>
    <span>{label}</span><meter aria-hidden="true" min={0} max={Math.max(max, 1)} value={count} /><strong>{count}</strong>
  </li>)}</ul>;
}

export function LegacyInsights({ tasks }: { tasks: LegacyTask[] }) {
  const completed = tasks.filter(({ checked }) => checked).length;
  return <Panel title="Current task overview">
    {tasks.length === 0 && <p>No saved tasks yet.</p>}
    <Counts items={[["Total tasks", tasks.length], ["Active tasks", tasks.length - completed],
      ["Completed tasks", completed], ["Current completion percentage", displayRate(rate(completed, tasks.length))]]} />
    <p>Legacy storage records task status only. Historical trends, due dates, and workspace breakdowns require the optional storage upgrade.</p>
    <a href="#/today">Storage upgrade options</a>
  </Panel>;
}

export default function Insights({ data }: { data: InsightsData }) {
  const { day: today, zone } = useLocalClock();
  const [preset, setPreset] = useState<Preset>("30");
  const [custom, setCustom] = useState({ start: today, end: today });
  const [selection, setSelection] = useState<InsightsScope>("workspaces");
  const options = useMemo((): [InsightsScope, string][] => {
    const { projects, lists, categories } = data.workspaces;
    const projectNames = new Map(projects.map(({ id, name, archivedAt }) => [id, archivedAt ? `${name} (archived)` : name]));
    return [["workspaces", "All active workspaces"], ["inbox", "Inbox"],
      ...projects.map(({ id }): [InsightsScope, string] => [`project:${id}`, `Project: ${projectNames.get(id)}`]),
      ...lists.map(({ id, name, projectId }): [InsightsScope, string] =>
        [`list:${id}`, `List: ${projectId ? `${projectNames.get(projectId)} / ` : ""}${name}`]),
      ...categories.map(({ id, name }): [InsightsScope, string] => [`category:${id}`, `Category: ${name}`]),
      ...data.tags.tags.map(({ id, name }): [InsightsScope, string] => [`tag:${id}`, `Tag: ${name}`])];
  }, [data.workspaces, data.tags.tags]);
  const scope = options.some(([value]) => value === selection) ? selection : "workspaces";
  const period = useMemo(() => resolvePeriod(preset, today, custom), [preset, today, custom]);
  const previous = useMemo(() => period && comparisonPeriod(preset, period), [preset, period]);
  // A timezone change can move a timestamp between dates even when today's date is unchanged.
  const summary = useMemo(() => summarizeInsights(data, scope, today, period, previous, preset === "all", zone),
    [data, scope, today, period, previous, preset, zone]);
  const completed = summary.ordinary + summary.recurring;
  const comparison = change(completed, summary.earlier);
  const { current, deadlines, placement, projects, trend } = summary;
  return <div className="insights-view">
    <Panel title="Date range and scope">
      <div className="insights-filters">
        <label>Date range<select value={preset} onChange={(event) => {
          const selected = presets.find(([value]) => value === event.target.value);
          if (selected) setPreset(selected[0]);
        }}>{presets.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
        {preset === "custom" && <>
          <label>Start date<input type="date" max={custom.end || today} value={custom.start}
            aria-invalid={!period} onChange={(event) => setCustom({ ...custom, start: event.target.value })} /></label>
          <label>End date<input type="date" min={custom.start} max={today} value={custom.end}
            aria-invalid={!period} onChange={(event) => setCustom({ ...custom, end: event.target.value })} /></label>
        </>}
        <label>Scope<select value={scope} onChange={(event) => {
          const option = options.find(([value]) => value === event.target.value);
          if (option) setSelection(option[0]);
        }}>{options.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
        <button type="button" className="secondary-button" onClick={() => {
          setPreset("30"); setSelection("workspaces"); setCustom({ start: today, end: today });
        }}>Reset insights filters</button>
      </div>
      <p role="status">{options.find(([value]) => value === scope)?.[1]} · {period
        ? preset === "all" ? `All recorded dates through ${period.end}` : `${period.start} to ${period.end}`
        : "Choose a valid start and end date on or before today."}</p>
      <p>Rolling periods include today. Dates use this device’s time zone.</p>
    </Panel>
    {period && <>
      <Panel title="Selected-period activity">
        <Counts items={[["Completed tasks", summary.ordinary], ["Completed recurring occurrences", summary.recurring],
          ["Tasks recorded", summary.created]]} />
        {previous && <p>Compared with {previous.start} to {previous.end}: {summary.earlier} recorded completions, change{" "}
          {comparison.absolute > 0 ? "+" : ""}{comparison.absolute}{comparison.percent === null
            ? " (percentage unavailable from a zero baseline)" : ` (${displayRate(comparison.percent)})`}.</p>}
        <p>These counts use surviving records and recorded timestamps. Reopening removes a task’s completion timestamp. Imported records count from their import date. {summary.unknown > 0 && `${summary.unknown} completed records lack a completion date.`}</p>
      </Panel>
      <Panel title="Completion trend">
        <p>Recorded task and recurring occurrence completions by local date.</p>
        {completed === 0 && <p>No recorded completions in this period.</p>}
        {trend.length > 0 && <Bars rows={trend} />}
      </Panel>
      <Panel title="Recorded due-date performance">
        <Counts items={[["On or before due day", summary.onTime], ["After due day", summary.late],
          ["Completed without a due date", summary.noDueDate]]} />
        <p>Uses the currently recorded due dates for completions in the selected period. Edited deadlines can change this result.</p>
      </Panel>
    </>}
    <Panel title="Current workload">
      <Counts items={[["Active tasks", current.active], ["Overdue tasks", current.overdue], ["Completed tasks", current.completed],
        ["Current completion percentage", displayRate(rate(current.completed, current.completed + current.active))]]} />
      <p>Based on current active and completed tasks in scope, independent of the selected period. Each recurring schedule counts once, using its earliest pending materialized date.</p>
      <div className="insights-layout">
        <div><h3>Priority</h3><Bars rows={Object.values(priorityLabels).map((label, index) => ({
          label, count: summary.priority[index] ?? 0 }))} maximum={current.active} /></div>
        <div><h3>Due-date status</h3><Bars maximum={current.active} rows={[
          { label: "Overdue", count: deadlines.overdue }, { label: "Due today", count: deadlines.today },
          { label: "Upcoming", count: deadlines.upcoming }, { label: "No due date", count: deadlines.undated },
          { label: "Schedules with no pending date", count: deadlines.unmaterialized },
        ]} /></div>
        <div><h3>Active task placement</h3><Bars maximum={current.active} rows={[
          { label: "Inbox", count: placement.inbox }, { label: "Organized in a list", count: placement.organized },
        ]} /></div>
      </div>
    </Panel>
    <Panel title="Project progress">
      {projects.length === 0 && <p>No projects in this scope.</p>}
      <div className="insights-layout">{projects.map(({ project, active, completed: done, overdue, lists }) => {
        const total = active + done;
        return <article className="workspace-card" key={project.id}>
          <h3><a href={workspaceHref("project", project.id)}>{project.name}</a></h3>
          {project.archivedAt && <p>Archived project</p>}
          <Counts items={[["Total tasks", total], ["Active", active], ["Completed", done], ["Overdue", overdue], ["Lists", lists],
            ["Current completion", displayRate(rate(done, total))]]} />
          {total > 0 && <progress aria-label={`${project.name} task completion`} max={total} value={done} />}
        </article>;
      })}</div>
    </Panel>
    <Panel title="Recurring tasks">
      <Counts items={[["Enabled schedules", summary.schedules], ["Pending materialized occurrences", summary.pending],
        ...(period ? [["Skipped in period", summary.skipped], ["Completion rate for materialized occurrences due in period",
          displayRate(rate(summary.scheduledCompleted, summary.eligibleOccurrences))]] as const : [])]} />
      <p>Enabled schedules are attached to active tasks and may have reached an end date or occurrence limit. Pending includes future occurrences already generated. The period rate counts completed occurrences among valid materialized dates through today, including skipped and still-pending dates in its denominator. This is partial schedule history.</p>
    </Panel>
    <Panel title="Current subtask progress">
      <Counts items={[["Subtasks", summary.subtaskTotal], ["Completed subtasks", summary.subtaskCompleted],
        ["Subtask completion percentage", displayRate(rate(summary.subtaskCompleted, summary.subtaskTotal))]]} />
      <p>Subtask records store current status. They have no completion timestamp.</p>
    </Panel>
    <Panel title="Categories and tags">
      <div className="insights-layout">
        <div><h3>Categories</h3><ul className="insights-breakdown">
          {[...data.workspaces.categories.map(({ id, name }) => ({ id, name })), { id: null, name: "Uncategorized" }].map(({ id, name }) => {
            const row = summary.categories.get(id);
            return row && <li key={id ?? "uncategorized"}>
              {id ? <button type="button" className="secondary-button" onClick={() => setSelection(`category:${id}`)}>{name}</button> : <strong>{name}</strong>}
              <p>{row.active + row.completed} total · {row.active} active · {row.completed} completed</p></li>;
          })}
        </ul>{summary.categories.size === 0 && <p>No categorized workload in this scope.</p>}</div>
        <div><h3>Tags</h3><ul className="insights-breakdown">{data.tags.tags.map(({ id, name }) => {
          const row = summary.tags.get(id);
          return row && <li key={id}><button type="button" className="secondary-button" onClick={() => setSelection(`tag:${id}`)}>{name}</button>
            <p>{row.active + row.completed} total · {row.active} active · {row.completed} completed</p></li>;
        })}</ul>{summary.tags.size === 0 && <p>No tagged tasks in this scope.</p>}
          <p>One task can have several tags, so tag totals overlap.</p></div>
      </div>
    </Panel>
  </div>;
}
