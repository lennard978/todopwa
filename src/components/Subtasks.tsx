import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Subtask } from "../data/models";
import { validateTaskTitle } from "../task-title";

export type SubtaskAction =
  | { type: "add"; title: string }
  | { type: "edit"; item: Subtask; title: string }
  | { type: "toggle" | "delete"; item: Subtask }
  | { type: "move"; index: number; direction: -1 | 1 };

export function SubtaskProgress({ items }: { items: Subtask[] }) {
  const completed = items.filter(({ checked }) => checked).length;
  const label = `${completed} of ${items.length} subtasks completed`;
  return <div className="subtask-progress">
    <span>{label}</span>
    {items.length > 0 && <progress aria-label={label} max={items.length} value={completed} />}
  </div>;
}

export function SubtaskPreview({ items }: { items: Subtask[] }) {
  return <details className="subtask-preview">
    <summary>Subtasks · {items.filter(({ checked }) => checked).length}/{items.length} complete</summary>
    <SubtaskProgress items={items} />
    <ul>{items.map(({ id, checked, title }) => <li key={id}>{checked ? "Done" : "Open"} · {title}</li>)}</ul>
  </details>;
}

export function SubtaskEditor({ items, disabled, onAction, onDraft, onPending }: {
  items: Subtask[];
  disabled: boolean;
  onAction: (action: SubtaskAction) => Promise<string | null>;
  onDraft: (dirty: boolean) => void;
  onPending: (pending: boolean) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const inProgress = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<Subtask | null>(null);
  const dirty = !!draft || editing !== null;
  useEffect(() => { onDraft(dirty); }, [dirty, onDraft]);

  async function run(action: SubtaskAction, success: string): Promise<boolean> {
    if (disabled || inProgress.current) return false;
    inProgress.current = true;
    setPending(true);
    onPending(true);
    setError("");
    setMessage("");
    try {
      const failure = await onAction(action);
      if (failure) { setError(failure); return false; }
      setMessage(success);
      return true;
    } finally {
      inProgress.current = false;
      setPending(false);
      onPending(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validation = validateTaskTitle(draft);
    if (validation) { setError(validation); return; }
    const saved = await run(editing ? { type: "edit", item: editing, title: draft } : { type: "add", title: draft },
      editing ? "Subtask updated." : "Subtask added.");
    if (saved) { setDraft(""); setEditing(null); input.current?.focus(); }
  }

  return <details className="subtask-editor">
    <summary>Manage subtasks</summary>
    <p>Subtask changes save immediately. Cancel only closes the parent editor. Parent completion is separate.</p>
    {items.length ? <SubtaskProgress items={items} /> : <p>No subtasks yet.</p>}
    <ul className="subtask-list">{items.map((item, index) => <li key={item.id}>
      <label><input type="checkbox" checked={item.checked} disabled={disabled || pending}
        onChange={() => void run({ type: "toggle", item }, item.checked ? "Subtask reopened." : "Subtask completed.")} /> {item.title}</label>
      <div className="move-controls">
        <button type="button" className="secondary-button" aria-label={`Edit subtask ${item.title}`} disabled={disabled || pending || !!editing || !!draft}
          onClick={() => { setEditing(item); setDraft(item.title); input.current?.focus(); }}>Edit</button>
        <button type="button" className="secondary-button" aria-label={`Delete subtask ${item.title}`} disabled={disabled || pending || editing?.id === item.id}
          onClick={() => void run({ type: "delete", item }, "Subtask deleted.")}>Delete</button>
        <button type="button" className="secondary-button" aria-label={`Move subtask ${item.title} up`} aria-disabled={index === 0 || disabled || pending}
          onClick={() => { if (index > 0) void run({ type: "move", index, direction: -1 }, "Subtask moved up."); }}>↑</button>
        <button type="button" className="secondary-button" aria-label={`Move subtask ${item.title} down`} aria-disabled={index + 1 === items.length || disabled || pending}
          onClick={() => { if (index + 1 < items.length) void run({ type: "move", index, direction: 1 }, "Subtask moved down."); }}>↓</button>
      </div>
    </li>)}</ul>
    <form onSubmit={(event) => void submit(event)}>
      <label htmlFor={id}>{editing ? "Edit subtask title" : "New subtask title"}</label>
      <input type="text" id={id} ref={input} value={draft} readOnly={disabled || pending} onChange={(event) => setDraft(event.target.value)} />
      <div className="move-controls">
        <button type="submit" className="secondary-button" disabled={disabled || pending || !draft.trim()}>{editing ? "Save subtask" : "Add subtask"}</button>
        {(editing || draft) && <button type="button" className="secondary-button" disabled={pending} onClick={() => {
          setEditing(null); setDraft(""); setError(""); input.current?.focus();
        }}>Discard subtask draft</button>}
      </div>
    </form>
    <span role="status">{pending ? "Saving subtask…" : message}</span>
    {error && <p role="alert">{error}</p>}
  </details>;
}
