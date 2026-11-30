import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Project, TaskList } from "../data/models";
import { workspaceHref, type WorkspaceAction, type WorkspaceFields, type WorkspaceKind, type WorkspaceRecord, type Workspaces } from "../workspaces";

interface Editor { kind: WorkspaceKind; record: WorkspaceRecord | null; projectId: string | null }
type Action = (action: WorkspaceAction) => Promise<string | null>;
const colors = ["#c2410c", "#2563eb", "#15803d", "#7e22ce", "#be185d"];

function WorkspaceEditor({ editor, projects, close, onAction }: { editor: Editor; projects: Project[]; close: () => void; onAction: Action }) {
  const { kind, record, projectId } = editor;
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const [fields, setFields] = useState<WorkspaceFields>(() => ({
    name: record?.name ?? "", color: record?.color ?? "",
    description: record && "description" in record ? record.description ?? "" : "",
    projectId: record && "projectId" in record ? record.projectId : projectId,
  }));
  useEffect(() => {
    const el = dialog.current;
    const previous = document.activeElement;
    if (el?.showModal) el.showModal();
    else el?.setAttribute("open", "");
    input.current?.focus();
    return () => {
      if (el?.close) el.close();
      else el?.removeAttribute("open");
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !fields.name.trim()) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const message = await onAction({ type: "save", kind, record, fields });
      if (message) setError(message);
      else close();
    } finally { busy.current = false; setPending(false); }
  }
  return <dialog className="task-editor" ref={dialog} aria-labelledby={id}
    onCancel={(event) => { event.preventDefault(); if (!busy.current) close(); }}>
    <h2 id={id}>{record ? "Edit" : "Create"} {kind}</h2>
    <form className="workspace-form" onSubmit={(event) => void submit(event)}>
      <label>Name<input ref={input} required maxLength={200} value={fields.name} disabled={pending}
        onChange={(event) => setFields({ ...fields, name: event.target.value })} /></label>
      {kind === "project" && <label>Description<textarea rows={3} maxLength={10000} value={fields.description} disabled={pending}
        onChange={(event) => setFields({ ...fields, description: event.target.value })} /></label>}
      <label>Color<select value={fields.color} disabled={pending} onChange={(event) => setFields({ ...fields, color: event.target.value })}>
        <option value="">No color</option>
        {colors.map((color, index) => <option key={color} value={color}>{["Orange", "Blue", "Green", "Purple", "Pink"][index]}</option>)}
        {fields.color && !colors.includes(fields.color) && <option value={fields.color}>Current color</option>}
      </select></label>
      {kind === "list" && <label>Project<select value={fields.projectId ?? ""} disabled={pending}
        onChange={(event) => setFields({ ...fields, projectId: event.target.value || null })}>
        <option value="">Standalone</option>
        {projects.filter((project) => project.archivedAt === null || project.id === fields.projectId)
          .map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select></label>}
      {error && <p role="alert">{error}</p>}
      <div className="button-row">
        <button className="primary-button" disabled={pending || !fields.name.trim()} type="submit">Save {kind}</button>
        <button className="secondary-button" disabled={pending} type="button" onClick={close}>Cancel</button>
      </div>
    </form>
  </dialog>;
}

function ColorDot({ color }: { color: string | null }) {
  return color && <span className="workspace-color" style={{ backgroundColor: color }} aria-hidden="true" />;
}

export function WorkspacePanel({ data, counts, project, list, onAction }: {
  data: Workspaces;
  counts: ReadonlyMap<string, { active: number; completed: number }>;
  project?: Project | undefined;
  list?: TaskList | undefined;
  onAction: Action;
}) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const active = data.projects.filter(({ archivedAt }) => archivedAt === null);
  const archived = data.projects.filter(({ archivedAt }) => archivedAt !== null);
  const listGroups = new Map<string | null, TaskList[]>();
  for (const item of data.lists) {
    const group = listGroups.get(item.projectId);
    if (group) group.push(item);
    else listGroups.set(item.projectId, [item]);
  }
  async function act(action: WorkspaceAction): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try { setError(await onAction(action) ?? ""); } finally { busy.current = false; setPending(false); }
  }
  function edit(kind: WorkspaceKind, record: WorkspaceRecord | null, projectId: string | null = null) {
    setEditor({ kind, record, projectId });
  }
  function remove(kind: WorkspaceKind, record: WorkspaceRecord) {
    const consequence = kind === "list" ? "Its tasks will move to Inbox." : kind === "project"
      ? "Its lists will become standalone. Tasks and their details will be kept." : "Tasks will keep their other details and lose this category.";
    if (window.confirm(`Delete ${kind} “${record.name}”? ${consequence}`)) void act({ type: "delete", kind, record });
  }
  function moves(kind: "project" | "list", siblings: WorkspaceRecord[], index: number) {
    const item = siblings[index];
    if (!item || siblings.length < 2) return null;
    return <>{([-1, 1] as const).map((direction) => <button type="button" className="secondary-button" key={direction}
      aria-label={`Move ${kind} ${item.name} ${direction < 0 ? "up" : "down"}`}
      aria-disabled={pending || !siblings[index + direction]}
      onClick={() => { if (siblings[index + direction]) void act({ type: "move", kind, siblings, index, direction }); }}>
      {direction < 0 ? "↑" : "↓"}
    </button>)}</>;
  }
  function listRows(items: TaskList[], readOnly = false) {
    return items.length ? <ul className="workspace-items">{items.map((item, index) => <li key={item.id}>
      <a href={workspaceHref("list", item.id)}><ColorDot color={item.color} />{item.name}</a>
      {!readOnly && <div className="button-row">
        <button className="secondary-button" type="button" onClick={() => edit("list", item)}>Edit list {item.name}</button>
        {moves("list", items, index)}
      </div>}
    </li>)}</ul> : <p>No lists yet.</p>;
  }
  function card(item: Project, index: number) {
    const stat = counts.get(item.id) ?? { active: 0, completed: 0 };
    const total = stat.active + stat.completed;
    const memberships = listGroups.get(item.id) ?? [];
    return <article key={item.id} className="workspace-card">
      <h3><a href={workspaceHref("project", item.id)}><ColorDot color={item.color} />{item.name}</a></h3>
      {item.description && <p className="workspace-description">{item.description}</p>}
      <p>{memberships.length} {memberships.length === 1 ? "list" : "lists"} · {stat.active} active · {stat.completed} completed</p>
      {total > 0 && <progress aria-label={`${item.name} completion`} value={stat.completed} max={total} />}
      <div className="button-row">
        <button className="secondary-button" type="button" onClick={() => edit("project", item)}>Edit project {item.name}</button>
        {item.archivedAt === null && moves("project", active, index)}
      </div>
    </article>;
  }
  return <section className="workspace-panel" aria-label="Workspace management">
    {list ? <div className="button-row">
      <button className="secondary-button" type="button" onClick={() => edit("list", list)}>Edit list</button>
      <button className="secondary-button" type="button" disabled={pending} onClick={() => remove("list", list)}>Delete list</button>
      <a className="secondary-button" href={list.projectId ? workspaceHref("project", list.projectId) : "#/projects"}>Back to {list.projectId ? "project" : "Projects"}</a>
    </div> : project ? <>
      <div className="button-row">
        <button className="secondary-button" type="button" onClick={() => edit("project", project)}>Edit project</button>
        <button className="secondary-button" type="button" disabled={pending} onClick={() => void act({ type: "archive", project })}>
          {project.archivedAt ? "Restore project" : "Archive project"}
        </button>
        <button className="secondary-button" type="button" disabled={pending} onClick={() => remove("project", project)}>Delete project</button>
      </div>
      {project.description && <p className="workspace-description">{project.description}</p>}
      {project.archivedAt && <p>This project is archived. Restore it to resume managing its lists.</p>}
      <h2>Lists</h2>
      {!project.archivedAt && <button className="secondary-button" type="button" onClick={() => edit("list", null, project.id)}>Create list</button>}
      {listRows(listGroups.get(project.id) ?? [], !!project.archivedAt)}
    </> : <>
      <div className="button-row">
        <button className="primary-button" type="button" onClick={() => edit("project", null)}>Create project</button>
        <button className="secondary-button" type="button" onClick={() => edit("list", null)}>Create list</button>
        <button className="secondary-button" type="button" onClick={() => edit("category", null)}>Create category</button>
      </div>
      <h2>Active projects</h2>
      {active.length ? <div className="workspace-grid">{active.map(card)}</div> : <p>No projects yet.</p>}
      <details><summary>Archived projects ({archived.length})</summary>
        {archived.length ? <div className="workspace-grid">{archived.map(card)}</div> : <p>No archived projects.</p>}
      </details>
      <h2>Standalone lists</h2>{listRows(listGroups.get(null) ?? [])}
      <h2>Categories</h2>
      {data.categories.length ? <ul className="workspace-items">{data.categories.map((item) => <li key={item.id}>
        <span><ColorDot color={item.color} />{item.name}</span>
        <div className="button-row">
          <button className="secondary-button" type="button" onClick={() => edit("category", item)}>Edit category {item.name}</button>
          <button className="secondary-button" type="button" disabled={pending} onClick={() => remove("category", item)}>Delete category {item.name}</button>
        </div>
      </li>)}</ul> : <p>No categories yet.</p>}
    </>}
    {error && <p role="alert" className="notice notice-error">{error}</p>}
    {editor && <WorkspaceEditor editor={editor} projects={data.projects} onAction={onAction} close={() => setEditor(null)} />}
  </section>;
}
