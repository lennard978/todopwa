import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Task } from "../data/models";
import { calendarDays, monthOffset, shiftDay, utcDay, weekStart } from "../scheduling";
import { validDateOnly } from "../task-details";
import type { Workspaces } from "../workspaces";

const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" });
const monthDate = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" });

export default function Calendar({ selected, today, onDay, tasks, workspaces, projectId, listId, onProject, onList, series, onSeries }: {
  selected: string; today: string; onDay: (day: string) => void; tasks: Task[]; workspaces: Workspaces;
  projectId: string; listId: string; onProject: (id: string) => void; onList: (id: string) => void;
  series?: Task[]; onSeries?: (task: Task) => void;
}) {
  const [mode, setMode] = useState<"month" | "week">("month");
  const grid = useRef<HTMLDivElement>(null);
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const task of tasks) {
      const day = task.dueAt?.slice(0, 10);
      if (day) result.set(day, (result.get(day) ?? 0) + 1);
    }
    return result;
  }, [tasks]);
  const days = calendarDays(selected, mode);
  const currentDate = new Date(utcDay(selected));
  const title = mode === "month" ? monthDate.format(currentDate) :
    `${shortDate.format(new Date(utcDay(weekStart(selected))))} – ${shortDate.format(new Date(utcDay(shiftDay(weekStart(selected), 6))))}`;
  const navigate = (offset: number) => {
    const day = mode === "month" ? monthOffset(selected, offset) : shiftDay(selected, 7 * offset);
    if (validDateOnly(day)) onDay(day);
  };
  function onKey(event: KeyboardEvent<HTMLButtonElement>, day: string) {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const offset = offsets[event.key];
    const next = offset !== undefined ? shiftDay(day, offset) : event.key === "Home" ? weekStart(day) :
      event.key === "End" ? shiftDay(weekStart(day), 6) : event.key === "PageUp" ? monthOffset(day, -1) :
        event.key === "PageDown" ? monthOffset(day, 1) : null;
    if (!next || !validDateOnly(next)) return;
    event.preventDefault();
    onDay(next);
    requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus());
  }
  return <section className="calendar-panel" aria-label="Task calendar">
    <div className="button-row calendar-tools">
      <button type="button" className="secondary-button" aria-pressed={mode === "month"} onClick={() => setMode("month")}>Month</button>
      <button type="button" className="secondary-button" aria-pressed={mode === "week"} onClick={() => setMode("week")}>Week</button>
      <button type="button" className="secondary-button" onClick={() => onDay(today)}>Today</button>
    </div>
    <div className="calendar-title">
      <button type="button" className="secondary-button" aria-label={`Previous ${mode}`} onClick={() => navigate(-1)}>‹</button>
      <h2 aria-live="polite">{title}</h2>
      <button type="button" className="secondary-button" aria-label={`Next ${mode}`} onClick={() => navigate(1)}>›</button>
    </div>
    <div className="task-view-fields">
      <label>Calendar project<select value={projectId} onChange={(event) => onProject(event.target.value)}>
        <option value="">All projects</option>
        {workspaces.projects.filter(({ archivedAt }) => !archivedAt).map((project) => <option value={project.id} key={project.id}>{project.name}</option>)}
      </select></label>
      <label>Calendar list<select value={listId} onChange={(event) => onList(event.target.value)}>
        <option value="">All lists</option>
        {!projectId && <option value="inbox">Inbox</option>}
        {workspaces.lists.filter((list) => (!projectId || list.projectId === projectId) &&
          !workspaces.projects.some((project) => project.id === list.projectId && !!project.archivedAt))
          .map((list) => <option value={list.id} key={list.id}>{list.name}</option>)}
      </select></label>
    </div>
    <div className="calendar-grid" role="group" aria-label="Calendar days" ref={grid}>
      {days.slice(0, 7).map((_, index) => <span className="calendar-weekday" key={index} aria-hidden="true">
        {weekday.format(new Date(Date.UTC(2026, 0, 5 + index)))}</span>)}
      {days.map((day) => {
        if (!validDateOnly(day)) return <span key={day} />;
        const count = counts.get(day) ?? 0;
        const dayNumber = Number(day.slice(8));
        const dateLabel = fullDate.format(new Date(utcDay(day)));
        return <button type="button" key={day} data-day={day} tabIndex={day === selected ? 0 : -1}
          aria-pressed={day === selected} aria-current={day === today ? "date" : undefined}
          className={`calendar-day${mode === "month" && day.slice(0, 7) !== selected.slice(0, 7) ? " calendar-other-month" : ""}`}
          onKeyDown={(event) => onKey(event, day)} onClick={() => onDay(day)}>
          <span>{dayNumber}</span>{" "}{count > 0 && <><span className="calendar-count">{count}</span>{" "}</>}
          <span className="sr-only">{`${count === 0 ? "no tasks" : count === 1 ? "task" : "tasks"} · ${dateLabel}`}</span>
        </button>;
      })}
    </div>
    <p role="status">Selected {fullDate.format(currentDate)} · {counts.get(selected) ?? 0} {(counts.get(selected) ?? 0) === 1 ? "task" : "tasks"}</p>
    {!!series?.length && <details className="task-schedule"><summary>Repeating series</summary>
      <ul className="workspace-items">{series.map((task) => <li key={task.id}>
        <button type="button" className="secondary-button" onClick={() => onSeries?.(task)}>Edit series {task.title}</button>
      </li>)}</ul>
    </details>}
  </section>;
}
