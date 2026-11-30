import { useEffect, useMemo, useRef, useState } from "react";
import type { Reminder, Task, TaskOccurrence } from "../data/models";
import type { SchedulingAction } from "./TaskSchedule";

export function notificationPermission(): NotificationPermission | "unavailable" {
  return typeof Notification === "undefined" || !("serviceWorker" in navigator) ? "unavailable" : Notification.permission;
}

export function DueReminders({ reminders, tasks, occurrences, onAction }: {
  reminders: Reminder[]; tasks: Task[]; occurrences: ReadonlyMap<string, TaskOccurrence>; onAction: SchedulingAction;
}) {
  const [clock, setClock] = useState(() => new Date().toISOString());
  const [owner, setOwner] = useState(false);
  const [permission, setPermission] = useState(notificationPermission);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const active = useMemo(() => new Map(tasks.filter(({ status }) => status === "active").map((task) => [task.id, task])), [tasks]);
  const pending = useMemo(() => reminders.filter((reminder) => {
    if (reminder.status !== "pending" || !active.has(reminder.taskId)) return false;
    if (!reminder.occurrenceId) return true;
    const occurrence = occurrences.get(reminder.occurrenceId);
    return !!occurrence && !occurrence.completedAt && !occurrence.skippedAt;
  }), [active, occurrences, reminders]);
  const due = useMemo(() => pending.filter((reminder) => reminder.remindAt <= clock).slice(0, 20), [clock, pending]);
  const anyDue = due.length > 0;
  useEffect(() => {
    if (!pending.length) return;
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      clearTimeout(timer);
      const now = new Date(), iso = now.toISOString();
      setClock(iso);
      let delay = 15 * 60 * 1000;
      for (const reminder of pending) {
        if (reminder.remindAt > iso) delay = Math.min(delay, new Date(reminder.remindAt).getTime() - now.getTime());
      }
      timer = setTimeout(refresh, Math.max(1, delay));
    }
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [pending]);

  useEffect(() => {
    if (!anyDue || !navigator.locks) return;
    let gate: AbortController | undefined;
    let release: (() => void) | undefined;
    const refresh = () => {
      gate?.abort();
      release?.();
      setOwner(false);
      if (document.visibilityState !== "visible") return;
      const current = new AbortController();
      gate = current;
      void navigator.locks.request("todopwa:foreground-reminders:v1", { signal: current.signal }, async () => {
        if (current.signal.aborted) return;
        setOwner(true);
        await new Promise<void>((resolve) => { release = resolve; });
      }).catch(() => undefined);
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      gate?.abort();
      release?.();
      document.removeEventListener("visibilitychange", refresh);
      setOwner(false);
    };
  }, [anyDue]);

  async function requestPermission() {
    try {
      const result = await Notification.requestPermission();
      setPermission(result);
      setFeedback(result === "granted" ? "Browser alerts are available." : "Browser alerts are disabled. In-app reminders still work.");
    } catch {
      setPermission("unavailable");
      setFeedback("Browser alerts are unavailable. In-app reminders still work.");
    }
  }
  async function act(reminder: Reminder, type: "dismiss" | "notify", title: string) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const failed = await onAction({ type, reminder, title });
      if (failed) setError(failed);
      else setFeedback(type === "notify" ? "Browser alert requested. Acknowledge the reminder when ready." : "Reminder acknowledged.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  if (!owner || !anyDue) return feedback ? <p className="sr-only" role="status">{feedback}</p> : null;
  return <section className="reminder-panel" aria-label="Due reminders">
    <h2>Due reminders</h2>
    <p role="status">{due.length} {due.length === 1 ? "reminder is" : "reminders are"} ready.</p>
    <ul className="workspace-items">{due.map((reminder) => {
      const title = active.get(reminder.taskId)?.title ?? "Task";
      return <li key={reminder.id}>
        <div><strong>{title}</strong><br /><time dateTime={reminder.remindAt}>{new Date(reminder.remindAt).toLocaleString()}</time></div>
        <div className="button-row">
          <button type="button" className="secondary-button" disabled={busy} aria-label={`Acknowledge reminder for ${title}`}
            onClick={() => void act(reminder, "dismiss", title)}>Acknowledge</button>
          {permission === "granted" && <button type="button" className="secondary-button" disabled={busy}
            onClick={() => void act(reminder, "notify", title)}>Show browser alert</button>}
        </div>
      </li>;
    })}</ul>
    {permission === "default" && <button type="button" className="secondary-button" onClick={() => void requestPermission()}>Enable browser alerts</button>}
    {(permission === "denied" || permission === "unavailable") && <p>Browser alerts are unavailable or disabled. In-app reminders still work.</p>}
    {feedback && <p role="status">{feedback}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
