import { useEffect, useRef, useState } from "react";
import type { ScheduleAction } from "../data/scheduling-repository";
import type { RecurrenceRule, Reminder, Task, TaskOccurrence } from "../data/models";
import { DISABLED_SCHEDULE, reminderInput, scheduleFields, utcDay, type ScheduleFields } from "../scheduling";

export type SchedulingAction = (action: ScheduleAction) => Promise<string | null>;

export function TaskSchedule({ task, rule, occurrence, next, reminder, disabled, onAction, onBusy }: {
  task: Task; rule: RecurrenceRule | undefined; occurrence: TaskOccurrence | undefined; next: string | undefined;
  reminder: Reminder | undefined; disabled: boolean; onAction: SchedulingAction; onBusy: (busy: boolean) => void;
}) {
  const defaultFields: ScheduleFields = { frequency: "daily", interval: 1, daysOfWeek: [1], monthDay: null, endsAt: null, occurrenceCount: null };
  const [ruleDraft, setRuleDraft] = useState(() => rule ? scheduleFields(rule) : defaultFields);
  const [reminderDate, setReminderDate] = useState(() => reminder ? reminderInput(reminder.remindAt) : "");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const ruleRevision = useRef(rule);
  const reminderRevision = useRef(reminder);
  const acceptRuleUpdate = useRef(false), acceptReminderUpdate = useRef(false);
  useEffect(() => {
    if (acceptRuleUpdate.current && rule && rule.revision === (ruleRevision.current?.revision ?? -1) + 1) {
      ruleRevision.current = rule;
      acceptRuleUpdate.current = false;
    }
    if (acceptReminderUpdate.current && reminder && reminder.revision === (reminderRevision.current?.revision ?? -1) + 1) {
      reminderRevision.current = reminder;
      acceptReminderUpdate.current = false;
    }
  }, [rule, reminder, message]);
  async function run(action: ScheduleAction, success: string) {
    if (disabled || running.current) return;
    running.current = true;
    onBusy(true);
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const failure = await onAction(action);
      if (failure) setError(failure);
      else {
        if (action.type === "rule") acceptRuleUpdate.current = true;
        if (action.type === "reminder") {
          if (action.date) acceptReminderUpdate.current = true;
          else { reminderRevision.current = undefined; setReminderDate(""); }
        }
        setMessage(success);
      }
    } finally { running.current = false; setBusy(false); onBusy(false); }
  }
  return <details className="task-schedule">
    <summary>Repetition and reminders</summary>
    <p>Changes here save separately. The task editor changes the whole series; occurrence actions affect only that date.</p>
    {occurrence && <div className="button-row">
      <p>Occurrence · {occurrence.scheduledFor.slice(0, 10)}</p>
      <button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => void run({
        type: "occurrence", occurrence, operation: occurrence.completedAt ? "reopen" : "complete",
      }, occurrence.completedAt ? "Occurrence reopened." : "Occurrence completed.")}>{occurrence.completedAt ? "Reopen occurrence" : "Complete occurrence"}</button>
      {!occurrence.completedAt && <button type="button" className="secondary-button" disabled={busy || disabled}
        onClick={() => void run({ type: "occurrence", occurrence, operation: "skip" }, "Occurrence skipped.")}>Skip occurrence</button>}
    </div>}
    <fieldset className="task-detail-fields" disabled={busy || disabled}>
      <legend>Series schedule</legend>
      <p>{task.dueAt ? `Starts from the saved due date ${task.dueAt.slice(0, 10)}.` : "Save a task due date to start a repeating schedule."}</p>
      {rule && rule.endsAt !== DISABLED_SCHEDULE && <p>{next ? `Next generated occurrence ${next}.` : "No upcoming occurrence in the generated dates."}</p>}
      <div className="task-detail-pair">
        <label>Frequency<select value={ruleDraft.frequency} onChange={(event) => setRuleDraft({ ...ruleDraft, frequency: event.target.value as ScheduleFields["frequency"] })}>
          <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option>
        </select></label>
        <label>Repeat interval<input type="number" min="1" max="366" value={ruleDraft.interval || ""} onChange={(event) => setRuleDraft({ ...ruleDraft, interval: Number(event.target.value) })} /></label>
      </div>
      {ruleDraft.frequency === "weekly" && <fieldset className="task-tag-filters">
        <legend>Weekdays</legend>
        {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((name, index) =>
          <label key={name}><input type="checkbox" checked={ruleDraft.daysOfWeek.includes(index)} onChange={(event) => setRuleDraft({
            ...ruleDraft, daysOfWeek: event.target.checked ? [...ruleDraft.daysOfWeek, index] : ruleDraft.daysOfWeek.filter((day) => day !== index),
          })} /> {name}</label>)}
      </fieldset>}
      <div className="task-detail-pair">
        <label>End date<input type="date" value={ruleDraft.endsAt && ruleDraft.endsAt !== DISABLED_SCHEDULE ? ruleDraft.endsAt.slice(0, 10) : ""}
          onChange={(event) => setRuleDraft({ ...ruleDraft, endsAt: event.target.value ? utcDay(event.target.value) : null })} /></label>
        <label>Occurrence limit<input type="number" min="1" value={ruleDraft.occurrenceCount ?? ""}
          onChange={(event) => setRuleDraft({ ...ruleDraft, occurrenceCount: event.target.value ? Number(event.target.value) : null })} /></label>
      </div>
      <div className="button-row">
        <button type="button" className="secondary-button" disabled={!task.dueAt || task.status !== "active"}
          onClick={() => void run({ type: "rule", task, current: ruleRevision.current,
            fields: { ...ruleDraft, endsAt: ruleDraft.endsAt === DISABLED_SCHEDULE ? null : ruleDraft.endsAt } }, "Series schedule saved.")}>Save repetition</button>
        {rule && rule.endsAt !== DISABLED_SCHEDULE && <button type="button" className="secondary-button"
          onClick={() => void run({ type: "rule", task, current: ruleRevision.current,
            fields: { ...scheduleFields(rule), endsAt: DISABLED_SCHEDULE } }, "Repetition disabled. Completed occurrences are kept.")}>Disable repetition</button>}
      </div>
    </fieldset>
    <fieldset className="task-detail-fields" disabled={busy || disabled}>
      <legend>{occurrence ? "Occurrence reminder" : "Task reminder"}</legend>
      <label>Reminder date and time<input type="datetime-local" value={reminderDate} onChange={(event) => setReminderDate(event.target.value)} /></label>
      <p>Uses your local time when saved. Due reminders appear while Todo is open.</p>
      {reminder && <p>{reminder.status === "delivered" ? "Acknowledged" : "Pending"} · {new Date(reminder.remindAt).toLocaleString()}</p>}
      <div className="button-row">
        <button type="button" className="secondary-button" disabled={!reminderDate} onClick={() => void run({
          type: "reminder", task, occurrence, current: reminderRevision.current, date: reminderDate,
        }, "Reminder saved.")}>Save reminder</button>
        {reminder && <button type="button" className="secondary-button" onClick={() => void run({
          type: "reminder", task, occurrence, current: reminderRevision.current, date: "",
        }, "Reminder removed.")}>Remove reminder</button>}
      </div>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <p role="status">{busy ? "Saving…" : message}</p>
  </details>;
}
