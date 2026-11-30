import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { validateTaskTitle } from "../task-title";
import { DESCRIPTION_LIMIT, TAG_NAME_LIMIT, detailsError, normalizeTagName, priorityLabels, type TaskDetails } from "../task-details";
import type { Subtask, Tag, TaskPriority } from "../data/models";
import { SubtaskEditor, type SubtaskAction } from "./Subtasks";
import type { Assignment, Workspaces } from "../workspaces";

export type EditResult = { ok: true; assignment?: Assignment } | { ok: false; message: string; conflict?: boolean };
interface TaskEditorProps {
  title: string;
  completed: boolean;
  creating: boolean;
  details: TaskDetails | undefined;
  availableTags: Tag[];
  assignment: Assignment | undefined;
  workspaces: Workspaces;
  subtaskItems: Subtask[] | undefined;
  onSubtask: (action: SubtaskAction) => Promise<string | null>;
  extension?: ((disabled: boolean, onBusy: (busy: boolean) => void) => ReactNode) | undefined;
  unavailable: boolean;
  onSave: (title: string, details?: TaskDetails, assignment?: Assignment) => Promise<EditResult>;
  onReview: () => Promise<EditResult>;
  onClose: () => void;
}

export function TaskEditor({ title, completed, creating, details, availableTags, assignment, workspaces, subtaskItems, onSubtask, extension, unavailable, onSave, onReview, onClose }: TaskEditorProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  const [draft, setDraft] = useState(title);
  const [richDraft, setRichDraft] = useState(details);
  const [placement, setPlacement] = useState(assignment);
  const [tagName, setTagName] = useState("");
  const [tagFeedback, setTagFeedback] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [pending, setPending] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [subtaskDraft, setSubtaskDraft] = useState(false);
  const [subtaskPending, setSubtaskPending] = useState(false);
  const [schedulePending, setSchedulePending] = useState(false);
  const childPending = subtaskPending || schedulePending;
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
    if (busy.current || childPending) return;
    if (draft !== title || tagName.trim() || subtaskDraft || JSON.stringify(richDraft) !== JSON.stringify(details) ||
      JSON.stringify(placement) !== JSON.stringify(assignment)) setConfirmDiscard(true);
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
      else {
        const latest = result.assignment;
        if (assignment && latest) setPlacement((current) => current && ({
          listId: current.listId === assignment.listId ? latest.listId : current.listId,
          categoryId: current.categoryId === assignment.categoryId ? latest.categoryId : current.categoryId,
        }));
        setReviewed(true);
        input.current?.focus();
      }
    } catch {
      setError({ ok: false, message: "The task could not be saved. Try again." });
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy.current || childPending || unavailable || error?.conflict) return;
    if (subtaskDraft) { setError({ ok: false, message: "Save or discard the subtask draft before closing the task editor." }); return; }
    const validation = validateTaskTitle(draft) ||
      (tagName.trim() ? "Add the entered tag or clear its name before saving." : richDraft && detailsError(richDraft));
    if (validation) { setError({ ok: false, message: validation }); input.current?.focus(); return; }
    void run(() => onSave(draft.trim(), richDraft, placement), true);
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
      <header><h2 id={id}>{creating ? "Create task with details" : "Edit task"}</h2><button type="button" className="icon-button" aria-label="Close editor" onClick={close} disabled={pending || childPending}>×</button></header>
      {!creating && <p>{completed ? "Completed" : "Open"} · Current title: {title}</p>}
      <form onSubmit={submit}>
        <label htmlFor={`${id}-title`}>Task title</label>
        <textarea id={`${id}-title`} ref={input} rows={richDraft ? 2 : 3} value={draft} onChange={(event) => setDraft(event.target.value)} readOnly={pending || unavailable} aria-describedby={`${id}-feedback`} />
        {richDraft && <fieldset className="task-detail-fields" disabled={pending || unavailable}>
          <legend>Optional details</legend>
          {placement && <div className="task-detail-pair">
            <label>Destination<select value={placement.listId ?? ""} onChange={(event) => setPlacement({ ...placement, listId: event.target.value || null })}>
              <option value="">Inbox</option>
              {workspaces.lists.filter((list) => list.projectId === null || list.id === placement.listId ||
                workspaces.projects.some((project) => project.id === list.projectId && project.archivedAt === null))
                .map((list) => <option key={list.id} value={list.id}>{workspaces.projects.find((project) => project.id === list.projectId)?.name
                  ? `${workspaces.projects.find((project) => project.id === list.projectId)?.name} / ${list.name}` : list.name}</option>)}
              {placement.listId && !workspaces.lists.some((list) => list.id === placement.listId) &&
                <option value={placement.listId}>Unavailable list</option>}
            </select></label>
            <label>Category<select value={placement.categoryId ?? ""} onChange={(event) => setPlacement({ ...placement, categoryId: event.target.value || null })}>
              <option value="">No category</option>
              {workspaces.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
              {placement.categoryId && !workspaces.categories.some((category) => category.id === placement.categoryId) &&
                <option value={placement.categoryId}>Unavailable category</option>}
            </select></label>
          </div>}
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
          {assignment && <>
            <p>Destination: {assignment.listId ? workspaces.lists.find(({ id }) => id === assignment.listId)?.name ?? "Unavailable list" : "Inbox"}</p>
            <p>Category: {assignment.categoryId ? workspaces.categories.find(({ id }) => id === assignment.categoryId)?.name ?? "Unavailable category" : "None"}</p>
          </>}
          <p role="status">Review your draft before saving. Destination and category fields you left untouched follow the latest saved version.</p>
        </details>}
        {confirmDiscard ? (
          <div className="button-row"><p role="status">Discard your unsaved changes?</p><button type="button" className="secondary-button" onClick={onClose}>Discard changes</button><button ref={keepEditing} type="button" className="secondary-button" onClick={() => { setConfirmDiscard(false); input.current?.focus(); }}>Keep editing</button></div>
        ) : (
          <div className="button-row"><button type="submit" className="primary-button" disabled={pending || childPending || unavailable || error?.conflict}>{creating ? "Create task" : "Save changes"}</button><button type="button" className="secondary-button" disabled={pending || childPending} onClick={close}>Cancel</button></div>
        )}
      </form>
      {subtaskItems && <SubtaskEditor items={subtaskItems} onAction={onSubtask} disabled={unavailable || pending || confirmDiscard}
        onDraft={setSubtaskDraft} onPending={setSubtaskPending} />}
      {extension?.(unavailable || pending || confirmDiscard || subtaskPending, setSchedulePending)}
    </dialog>
  );
}
