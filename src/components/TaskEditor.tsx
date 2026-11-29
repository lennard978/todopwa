import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { validateTaskTitle } from "../task-title";

export type EditResult = { ok: true } | { ok: false; message: string; conflict?: boolean };
interface TaskEditorProps {
  title: string;
  completed: boolean;
  unavailable: boolean;
  onSave: (title: string) => Promise<EditResult>;
  onReview: () => Promise<EditResult>;
  onClose: () => void;
}

export function TaskEditor({ title, completed, unavailable, onSave, onReview, onClose }: TaskEditorProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const busy = useRef(false);
  const [draft, setDraft] = useState(title);
  const [pending, setPending] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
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

  const close = () => {
    if (busy.current) return;
    if (draft !== title) setConfirmDiscard(true);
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
    } catch {
      setError({ ok: false, message: "The task could not be saved. Try again." });
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy.current || unavailable || error?.conflict) return;
    const validation = validateTaskTitle(draft);
    if (validation) { setError({ ok: false, message: validation }); input.current?.focus(); return; }
    void run(() => onSave(draft.trim()), true);
  };

  return (
    <dialog ref={dialog} className="task-editor" aria-labelledby={id} onCancel={(event) => { event.preventDefault(); close(); }}>
      <header><h2 id={id}>Edit task</h2><button type="button" className="icon-button" aria-label="Close editor" onClick={close} disabled={pending}>×</button></header>
      <p>{completed ? "Completed" : "Open"} · Current title: {title}</p>
      <form onSubmit={submit}>
        <label htmlFor={`${id}-title`}>Task title</label>
        <textarea id={`${id}-title`} ref={input} rows={3} value={draft} onChange={(event) => setDraft(event.target.value)} readOnly={pending || unavailable} aria-describedby={`${id}-feedback`} />
        <div id={`${id}-feedback`}>
          {unavailable ? <p role="alert">Storage mode changed. This draft cannot be saved. Reopen the task in the current mode.</p> : error && <p role="alert">{error.message}</p>}
          {pending && <p role="status">Working…</p>}
        </div>
        {error?.conflict && !unavailable && <button type="button" className="secondary-button" onClick={() => void run(onReview, false)}>Review latest version</button>}
        {confirmDiscard ? (
          <div className="button-row"><p>Discard your unsaved changes?</p><button type="button" className="secondary-button" onClick={onClose}>Discard changes</button><button type="button" className="secondary-button" onClick={() => { setConfirmDiscard(false); input.current?.focus(); }}>Keep editing</button></div>
        ) : (
          <div className="button-row"><button type="submit" className="primary-button" disabled={pending || unavailable || error?.conflict}>Save changes</button><button type="button" className="secondary-button" disabled={pending} onClick={close}>Cancel</button></div>
        )}
      </form>
    </dialog>
  );
}
