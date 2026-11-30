import { useEffect, useId, useRef, useState } from "react";
import type { Task as IndexedTask } from "../data/models";
import { dashboardStats, dueDate } from "../smart-views";
import { searchTerms, searchText, type TaskResult } from "../task-organization";
import type { Task } from "../types";
import { workspaceHref, type Workspaces } from "../workspaces";

const dayFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" });
const dueFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

export function Dashboard({ day, stats, rich, legacy, workspaces, counts, occurrences, onEdit }: {
  day: string; stats: ReturnType<typeof dashboardStats>; rich: boolean; legacy: Task[];
  workspaces: Workspaces; counts: ReadonlyMap<string, { active: number; completed: number }>;
  occurrences?: ReadonlyMap<string, unknown>;
  onEdit: (task: Task) => void;
}) {
  const active = rich ? stats.active : legacy.filter(({ checked }) => !checked).length;
  const completed = rich ? stats.completed : legacy.length - active;
  function preview(title: string, items: IndexedTask[], href: string) {
    return <section className="dashboard-panel">
      <h3>{title}</h3>
      {items.length === 0 ? <p>No tasks in this group.</p> : items.map((task) => <div className="dashboard-task" key={task.id}>
        <button type="button" className="text-button" onClick={() => onEdit({ id: task.id, title: task.title, checked: false })}>{task.title}</button>
        <span>{occurrences?.has(task.id) && "Occurrence · "}<time dateTime={dueDate(task)}>{dueFormatter.format(new Date(`${dueDate(task)}T00:00:00Z`))}</time></span>
      </div>)}
      <a href={href}>View {title.toLowerCase()}</a>
    </section>;
  }
  const totalDue = stats.due + stats.dueCompleted;
  return <section className="dashboard" aria-label="Dashboard summary">
    <div className="welcome-block">
      <time dateTime={day}>{dayFormatter.format(new Date(`${day}T00:00:00Z`))}</time>
      <h2>Plan your day</h2>
      <button type="button" className="secondary-button" onClick={() => document.getElementById("new-task")?.focus()}>Quick add</button>
    </div>
    <div className="dashboard-grid">
      <a href="#/dashboard/active"><span>Active</span><strong>{active}</strong></a>
      {rich && <>
        <a href="#/today/due"><span>Due today</span><strong>{stats.due}</strong></a>
        <a href="#/today/overdue"><span>Overdue</span><strong>{stats.overdue}</strong></a>
        <a href="#/upcoming"><span>Upcoming</span><strong>{stats.upcoming}</strong></a>
      </>}
      <a href="#/completed"><span>Completed</span><strong>{completed}</strong></a>
    </div>
    {rich && <>
      <section className="dashboard-panel">
        <h3>Today’s due-task progress</h3>
        <p>{stats.dueCompleted} of {totalDue} tasks due today completed. {stats.completedToday} tasks recorded as completed today.</p>
        {totalDue > 0 && <progress aria-label="Tasks due today completed" value={stats.dueCompleted} max={totalDue} />}
        <p>Active workload excludes archived projects and includes Inbox.</p>
      </section>
      <div className="dashboard-columns">
        {preview("Tasks needing attention", stats.attention, "#/today")}
        {preview("Upcoming tasks", stats.upcomingTasks, "#/upcoming")}
      </div>
      <section className="dashboard-panel">
        <h3>Active projects</h3>
        {workspaces.projects.some(({ archivedAt }) => !archivedAt) ? workspaces.projects.filter(({ archivedAt }) => !archivedAt).map((project) => {
          const stat = counts.get(project.id) ?? { active: 0, completed: 0 };
          return <div className="dashboard-task" key={project.id}>
            <a href={workspaceHref("project", project.id)}>{project.name}</a>
            <span>{stat.completed} completed · {stat.active} active</span>
            {stat.completed + stat.active > 0 && <progress aria-label={`${project.name} completion`} value={stat.completed} max={stat.completed + stat.active} />}
          </div>;
        }) : <p>No active projects.</p>}
        <a href="#/projects">Open Projects</a>
      </section>
    </>}
  </section>;
}

export function GlobalSearch({ index, workspaces, onTask, onCategory, onClose }: {
  index: TaskResult[]; workspaces: Workspaces; onTask: (entry: TaskResult) => void;
  onCategory: (id: string) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const current = dialog.current;
    const previous = document.activeElement;
    if (current?.showModal) current.showModal();
    else current?.setAttribute("open", "");
    input.current?.focus();
    return () => {
      if (current?.close) current.close();
      else current?.removeAttribute("open");
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  const terms = searchTerms(query);
  const matches = (value: string) => terms.length > 0 && terms.every((term) => value.includes(term));
  const tasks = index.filter((entry) => matches(entry.search));
  const items = [
    ...workspaces.projects.map((item) => ({ ...item, kind: "project" as const })),
    ...workspaces.lists.map((item) => ({ ...item, kind: "list" as const })),
    ...workspaces.categories.map((item) => ({ ...item, kind: "category" as const })),
  ].filter((item) => matches(searchText(item.name)));
  return <dialog className="task-editor global-search" ref={dialog} aria-labelledby={id}
    onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header><h2 id={id}>Global search</h2><button className="secondary-button" type="button" onClick={onClose}>Close</button></header>
    <label className="global-search-field">Search tasks and workspaces<input ref={input} type="search" value={query}
      onChange={(event) => setQuery(event.target.value)} /></label>
    <p role="status">{terms.length ? tasks.length + items.length === 0 ? "No matches. Try a shorter search or a different name." :
      `${tasks.length + items.length} matches${tasks.length > 30 || items.length > 30 ? ". Refine your search to see more." : ""}` :
      "Enter a task or workspace name."}</p>
    {tasks.length > 0 && <section><h3>Tasks</h3>{tasks.slice(0, 30).map((entry) =>
      <button key={entry.item.id} className="secondary-button" type="button" onClick={() => onTask(entry)}>{entry.item.title}</button>)}</section>}
    {items.length > 0 && <section><h3>Workspaces</h3>{items.slice(0, 30).map((item) => item.kind === "category"
      ? <button key={item.id} className="secondary-button" type="button" onClick={() => onCategory(item.id)}>Category · {item.name}</button>
      : <a key={item.id} className="secondary-button" href={workspaceHref(item.kind, item.id)} onClick={onClose}>
        {item.kind === "list" ? "List" : "Project"} · {item.name}</a>)}</section>}
  </dialog>;
}
