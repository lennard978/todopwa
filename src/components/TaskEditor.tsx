import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { validateTaskTitle } from "../task-title";
import { DESCRIPTION_LIMIT, TAG_NAME_LIMIT, detailsError, normalizeTagName, priorityLabels, type TaskDetails } from "../task-details";
import type { Subtask, Tag, TaskPriority } from "../data/models";
import { SubtaskEditor, type SubtaskAction } from "./Subtasks";

export type EditResult = { ok: true } | { ok: false; message: string; conflict?: boolean };
interface TaskEditorProps {
  title: string;
  completed: boolean;
  creating: boolean;
  details: TaskDetails | undefined;
  availableTags: Tag[];
  subtaskItems: Subtask[] | undefined;
  onSubtask: (action: SubtaskAction) => Promise<string | null>;
  unavailable: boolean;
  onSave: (title: string, details?: TaskDetails) => Promise<EditResult>;
  onReview: () => Promise<EditResult>;
  onClose: () => void;
}

export function TaskEditor({ title, completed, creating, details, availableTags, subtaskItems, onSubtask, unavailable, onSave, onReview, onClose }: TaskEditorProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  const [draft, setDraft] = useState(title);
  const [richDraft, setRichDraft] = useState(details);
  const [tagName, setTagName] = useState("");
  const [tagFeedback, setTagFeedback] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [pending, setPending] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [subtaskDraft, setSubtaskDraft] = useState(false);
  const [subtaskPending, setSubtaskPending] = useState(false);
  const [error, setError] = useState<Extract<EditResult, { ok: false }> | null>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    if (element?.showModal) element.showModal();
    else element?.setAttribute("open", "");
    input.current?.focus();
    return () => {
      if (element?.close) element.close();
      else element?.removeAttribute("open");
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      else document.getElementById("main-content")?.focus();
    };
  }, []);
  useEffect(() => {
    if (confirmDiscard) keepEditing.current?.focus();
  }, [confirmDiscard]);

  const close = () => {
    if (busy.current || subtaskPending) return;
    if (draft !== title || tagName.trim() || subtaskDraft || JSON.stringify(richDraft) !== JSON.stringify(details)) setConfirmDiscard(true);
    else onClose();
  };
  const run = async (action: () => Promise<EditResult>, closeOnSuccess: boolean) => {
    if (busy.current || unavailable) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await action();
      if (!result.ok) setError(result);
      else if (closeOnSuccess) onClose();
      else { setReviewed(true); input.current?.focus(); }
    } catch {
      setError({ ok: false, message: "The task could not be saved. Try again." });
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy.current || subtaskPending || unavailable || error?.conflict) return;
    if (subtaskDraft) { setError({ ok: false, message: "Save or discard the subtask draft before closing the task editor." }); return; }
    const validation = validateTaskTitle(draft) ||
      (tagName.trim() ? "Add the entered tag or clear its name before saving." : richDraft && detailsError(richDraft));
    if (validation) { setError({ ok: false, message: validation }); input.current?.focus(); return; }
    void run(() => onSave(draft.trim(), richDraft), true);
  };

  const addTag = (name: string, selectedId?: string) => {
    if (!richDraft) return;
    const normalized = normalizeTagName(name);
    if (!normalized || normalized.length > TAG_NAME_LIMIT || name.trim().length > TAG_NAME_LIMIT) {
      setTagFeedback("Tag names must be between 1 and 100 characters.");
      return;
    }
    const existing = availableTags?.find((tag) => selectedId ? tag.id === selectedId : tag.normalizedName === normalized);
    if (richDraft.tags.some((tag) => normalizeTagName(tag.name) === normalized || (existing && tag.id === existing.id))) {
      setTagFeedback("That tag is already assigned.");
    } else {
      setRichDraft({ ...richDraft, tags: [...richDraft.tags, { id: existing?.id ?? null, name: existing?.name ?? name.trim() }] });
      setTagFeedback(`Selected tag ${existing?.name ?? name.trim()}.`);
    }
    if (!selectedId) setTagName("");
  };

  return (
    <dialog ref={dialog} className="task-editor" aria-labelledby={id} onCancel={(event) => { event.preventDefault(); close(); }}>
      <header><h2 id={id}>{creating ? "Create task with details" : "Edit task"}</h2><button type="button" className="icon-button" aria-label="Close editor" onClick={close} disabled={pending || subtaskPending}>×</button></header>
      {!creating && <p>{completed ? "Completed" : "Open"} · Current title: {title}</p>}
      <form onSubmit={submit}>
        <label htmlFor={`${id}-title`}>Task title</label>
        <textarea id={`${id}-title`} ref={input} rows={richDraft ? 2 : 3} value={draft} onChange={(event) => setDraft(event.target.value)} readOnly={pending || unavailable} aria-describedby={`${id}-feedback`} />
        {richDraft && <fieldset className="task-detail-fields" disabled={pending || unavailable}>
          <legend>Optional details</legend>
          <label htmlFor={`${id}-notes`}>Description</label>
          <textarea id={`${id}-notes`} rows={3} maxLength={DESCRIPTION_LIMIT} value={richDraft.notes} onChange={(event) => setRichDraft({ ...richDraft, notes: event.target.value })} />
          <div className="task-detail-pair">
            <label>Priority<select value={richDraft.priority} onChange={(event) => setRichDraft({ ...richDraft, priority: Number(event.target.value) as TaskPriority })}>
              {Object.entries(priorityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
            <label>Due date<input type="date" min="0001-01-01" max="9999-12-31" value={richDraft.dueDate} onChange={(event) => setRichDraft({ ...richDraft, dueDate: event.target.value })} /></label>
          </div>
          {richDraft.tags.length > 0 && <ul className="task-chips" aria-label="Selected tags">{richDraft.tags.map((tag) => (
            <li key={tag.id ?? normalizeTagName(tag.name)}><button type="button" aria-label={`Remove tag ${tag.name}`}
              onClick={() => { setRichDraft({ ...richDraft, tags: richDraft.tags.filter((choice) => choice !== tag) }); setTagFeedback(`Removed tag ${tag.name}.`); document.getElementById(`${id}-tag`)?.focus(); }}>{tag.name} ×</button></li>
          ))}</ul>}
          {!!availableTags?.length && <label>Existing tags<select value="" onChange={(event) => {
            const tag = availableTags.find(({ id }) => id === event.target.value);
            if (tag) addTag(tag.name, tag.id);
          }}>
            <option value="">Choose a tag</option>
            {availableTags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
          </select></label>}
          <label htmlFor={`${id}-tag`}>New tag name</label>
          <div className="task-detail-pair">
            <input id={`${id}-tag`} value={tagName} maxLength={TAG_NAME_LIMIT} onChange={(event) => setTagName(event.target.value)} onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (tagName.trim()) addTag(tagName); }
            }} />
            <button type="button" className="secondary-button" disabled={!tagName.trim()} onClick={() => addTag(tagName)}>Add tag</button>
          </div>
          <span role="status">{tagFeedback}</span>
        </fieldset>}
        <div id={`${id}-feedback`}>
          {unavailable ? <p role="alert">Storage mode changed. This draft cannot be saved. Reopen the task in the current mode.</p> : error && <p role="alert">{error.message}</p>}
          {pending && <p role="status">Working…</p>}
        </div>
        {error?.conflict && !unavailable && <button type="button" className="secondary-button" onClick={() => void run(onReview, false)}>Review latest version</button>}
        {reviewed && details && <details open><summary>Latest saved details</summary>
          <p>Description: {details.notes || "None"}</p><p>Priority: {priorityLabels[details.priority]}</p>
          <p>Due date: {details.dueDate || "None"}</p><p>Tags: {details.tags.map(({ name }) => name).join(", ") || "None"}</p>
          <p role="status">Your draft is unchanged. Saving will apply the values in this form.</p>
        </details>}
        {confirmDiscard ? (
          <div className="button-row"><p role="status">Discard your unsaved changes?</p><button type="button" className="secondary-button" onClick={onClose}>Discard changes</button><button ref={keepEditing} type="button" className="secondary-button" onClick={() => { setConfirmDiscard(false); input.current?.focus(); }}>Keep editing</button></div>
        ) : (
          <div className="button-row"><button type="submit" className="primary-button" disabled={pending || subtaskPending || unavailable || error?.conflict}>{creating ? "Create task" : "Save changes"}</button><button type="button" className="secondary-button" disabled={pending || subtaskPending} onClick={close}>Cancel</button></div>
        )}
      </form>
      {subtaskItems && <SubtaskEditor items={subtaskItems} onAction={onSubtask} disabled={unavailable || pending || confirmDiscard}
        onDraft={setSubtaskDraft} onPending={setSubtaskPending} />}
    </dialog>
  );
}
