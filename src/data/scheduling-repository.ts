import Dexie, { liveQuery } from "dexie";
import { DISABLED_SCHEDULE, localReminderInstant, occurrenceDays, onSchedule, utcDay, type ScheduleFields, type SchedulingSnapshot } from "../scheduling";
import { validDateOnly } from "../task-details";
import type { TodoDatabase } from "./database";
import { StorageConflictError, StorageError, StorageNotFoundError, toStorageError } from "./errors";
import type { RecurrenceRule, Reminder, Task, TaskOccurrence } from "./models";
import type { TodoRepositories } from "./repositories";
import { RelationshipIntegrityManager } from "./integrity";
import { taskOccurrenceSchema, taskSchema } from "./schemas";

export type ScheduleAction =
  | { type: "rule"; task: Task; current: RecurrenceRule | undefined; fields: ScheduleFields }
  | { type: "occurrence"; occurrence: TaskOccurrence; operation: "complete" | "reopen" | "skip" }
  | { type: "reminder"; task: Task; occurrence?: TaskOccurrence | undefined; current: Reminder | undefined; date: string }
  | { type: "dismiss" | "notify"; reminder: Reminder; title: string };

export class SchedulingRepository {
  private readonly integrity: RelationshipIntegrityManager;

  constructor(private readonly database: TodoDatabase, private readonly repos: TodoRepositories, private readonly now: () => string) {
    this.integrity = new RelationshipIntegrityManager(database, { now, createId: () => crypto.randomUUID() });
  }

  observe(publish: (value: SchedulingSnapshot) => void, onError: (error: StorageError) => void): () => void {
    const subscription = liveQuery(() => this.database.transaction("r", [
      this.database.recurrenceRules, this.database.taskOccurrences, this.database.reminders,
    ], async () => {
      const [rules, occurrences, reminders] = await Promise.all([
        this.repos.recurrenceRules.list(), this.repos.taskOccurrences.list(), this.repos.reminders.list(),
      ]);
      return { rules, occurrences, reminders };
    })).subscribe({ next: publish, error: (error) => onError(toStorageError(error)) });
    return () => subscription.unsubscribe();
  }

  private async atomic<T>(operation: () => Promise<T>): Promise<T> {
    try { return await this.database.transaction("rw", this.database.tables, operation); }
    catch (error) { throw toStorageError(error); }
  }

  private async requireTask(id: string, revision?: number): Promise<Task> {
    const current = await this.repos.tasks.get(id);
    if (!current || current.deletedAt !== null) throw new StorageNotFoundError(id);
    if (revision !== undefined && current.revision !== revision) throw new StorageConflictError(id, revision, current.revision);
    return current;
  }

  generate(from: string, through: string): Promise<void> {
    return this.atomic(async () => {
      const rules = await this.repos.recurrenceRules.list();
      if (!rules.some((rule) => rule.endsAt !== DISABLED_SCHEDULE)) return;
      const taskIds = rules.map(({ taskId }) => taskId);
      const [tasks, existing] = await Promise.all([
        this.database.tasks.bulkGet(taskIds),
        this.database.taskOccurrences.where("scheduledFor").between(utcDay(from), `${through}T23:59:59.999Z`, true, true).toArray(),
      ]);
      const known = new Set(existing.map((entry) => `${entry.recurrenceRuleId}/${entry.scheduledFor.slice(0, 10)}`));
      const timestamp = this.now();
      const generated: TaskOccurrence[] = [];
      const parents: Array<{ tableName: string; entity: Task | RecurrenceRule }> = [];
      for (const [index, rule] of rules.entries()) {
        const task = tasks[index];
        if (!task || task.deletedAt || task.status !== "active" || !task.dueAt) continue;
        const days = occurrenceDays(task.dueAt.slice(0, 10), rule, from, through)
          .filter((day) => !known.has(`${rule.id}/${day}`));
        if (!days.length) continue;
        parents.push({ tableName: "tasks", entity: taskSchema.parse(task) }, { tableName: "recurrenceRules", entity: rule });
        for (const day of days) {
          generated.push(taskOccurrenceSchema.parse({
            id: `occurrence/${rule.id}/${day}`, taskId: task.id, recurrenceRuleId: rule.id,
            scheduledFor: utcDay(day), completedAt: null, skippedAt: null,
            revision: 0, deletedAt: null, deletionBatchId: null, createdAt: timestamp, updatedAt: timestamp,
          }));
        }
      }
      if (!generated.length) return;
      await this.integrity.validateTogether([...parents, ...generated.map((entity) => ({ tableName: "taskOccurrences", entity }))]);
      try { await this.database.taskOccurrences.bulkAdd(generated); }
      catch (error) { throw error instanceof Dexie.BulkError ? (error.failures[0] ?? error) : error; }
    });
  }

  async apply(action: ScheduleAction): Promise<void> {
    if (action.type === "notify") { await this.notify(action.reminder, action.title); return; }
    await this.atomic(async () => {
      switch (action.type) {
        case "rule": await this.saveRule(action); break;
        case "occurrence": {
          const current = await this.repos.taskOccurrences.get(action.occurrence.id);
          if (!current || current.deletedAt || current.skippedAt) throw new StorageNotFoundError(action.occurrence.id);
          await this.requireTask(current.taskId);
          const rule = await this.repos.recurrenceRules.get(current.recurrenceRuleId);
          if (!rule || rule.deletedAt || (action.operation !== "skip" &&
            !await this.isScheduled(current, rule))) throw new StorageError("conflict", "The schedule changed. Review this occurrence.");
          if (action.operation === "skip" && current.completedAt) throw new StorageError("validation-failed", "Reopen the occurrence before skipping it.");
          await this.repos.taskOccurrences.update(current.id, action.occurrence.revision,
            action.operation === "skip" ? { skippedAt: this.now() } : { completedAt: action.operation === "complete" ? this.now() : null });
          if (action.operation !== "reopen") {
            const reminders = await this.database.reminders.where("occurrenceId").equals(current.id).toArray();
            for (const reminder of reminders) if (!reminder.deletedAt && reminder.status === "pending") {
              await this.repos.reminders.update(reminder.id, reminder.revision, { status: "cancelled" });
            }
          }
          break;
        }
        case "reminder": await this.saveReminder(action); break;
        case "dismiss": {
          const current = await this.requireDue(action.reminder);
          await this.repos.reminders.update(current.id, current.revision, { status: "delivered" });
          break;
        }
      }
    });
  }

  private async isScheduled(occurrence: TaskOccurrence, rule: RecurrenceRule): Promise<boolean> {
    const task = await this.requireTask(occurrence.taskId);
    return task.status === "active" && !!task.dueAt &&
      onSchedule(occurrence.scheduledFor.slice(0, 10), task.dueAt.slice(0, 10), rule);
  }

  private async saveRule({ task, current, fields }: Extract<ScheduleAction, { type: "rule" }>): Promise<void> {
    const parent = await this.requireTask(task.id, task.revision);
    if (fields.endsAt !== DISABLED_SCHEDULE && (!parent.dueAt || !validDateOnly(parent.dueAt.slice(0, 10)) || parent.status !== "active")) {
      throw new StorageError("validation-failed", "Set a due date on the task before adding repetition.");
    }
    if (fields.endsAt !== DISABLED_SCHEDULE && (fields.endsAt && parent.dueAt && fields.endsAt.slice(0, 10) < parent.dueAt.slice(0, 10) ||
      fields.frequency === "weekly" && !fields.daysOfWeek.length)) {
      throw new StorageError("validation-failed", "Choose a weekday or an end date on or after the task’s start, as applicable.");
    }
    const stored = await this.database.recurrenceRules.where("taskId").equals(parent.id).first();
    if (stored?.id !== current?.id || stored?.revision !== current?.revision || stored?.deletedAt) {
      throw new StorageError("conflict", "The recurrence rule changed. Reopen the task.");
    }
    if (current) await this.repos.recurrenceRules.update(current.id, current.revision, fields);
    else await this.repos.recurrenceRules.create({ taskId: parent.id, ...fields });
  }

  private async saveReminder({ task, current, date, occurrence }: Extract<ScheduleAction, { type: "reminder" }>): Promise<void> {
    await this.requireTask(task.id, task.revision);
    if (occurrence) {
      const saved = await this.repos.taskOccurrences.get(occurrence.id);
      if (!saved || saved.deletedAt || saved.taskId !== task.id || saved.revision !== occurrence.revision || saved.completedAt || saved.skippedAt) {
        throw new StorageError("conflict", "The occurrence changed. Reopen the task.");
      }
    }
    const active = (await this.database.reminders.where("taskId").equals(task.id).toArray())
      .find((reminder) => !reminder.deletedAt && reminder.status !== "cancelled" && reminder.occurrenceId === (occurrence?.id ?? null));
    if (active?.id !== current?.id || active?.revision !== current?.revision) {
      throw new StorageError("conflict", "The reminder changed in another tab. Reopen the task.");
    }
    if (!date) {
      if (active) await this.repos.reminders.update(active.id, active.revision, { status: "cancelled" });
      return;
    }
    const remindAt = localReminderInstant(date);
    if (!remindAt) throw new StorageError("validation-failed", "Choose a valid local date and time.");
    if (active) await this.repos.reminders.update(active.id, active.revision, { remindAt, status: "pending" });
    else await this.repos.reminders.create({ taskId: task.id, occurrenceId: occurrence?.id ?? null, remindAt, status: "pending" });
  }

  private async requireDue(reminder: Reminder): Promise<Reminder> {
    const current = await this.repos.reminders.get(reminder.id);
    if (!current || current.deletedAt || current.revision !== reminder.revision ||
      current.status !== "pending" || current.remindAt > this.now()) {
      throw new StorageError("conflict", "The reminder is no longer pending.");
    }
    const task = await this.requireTask(current.taskId);
    if (task.status !== "active") throw new StorageError("conflict", "This task is no longer active.");
    if (current.occurrenceId) {
      const occurrence = await this.repos.taskOccurrences.get(current.occurrenceId);
      const rule = occurrence && await this.repos.recurrenceRules.get(occurrence.recurrenceRuleId);
      if (!occurrence || occurrence.deletedAt || occurrence.completedAt || occurrence.skippedAt || !rule || rule.deletedAt ||
        !await this.isScheduled(occurrence, rule)) throw new StorageError("conflict", "The reminder’s occurrence is no longer active.");
    }
    return current;
  }

  private async notify(reminder: Reminder, title: string): Promise<void> {
    if (typeof Notification === "undefined" || !("serviceWorker" in navigator) || Notification.permission !== "granted") {
      throw new StorageError("validation-failed", "Browser notifications are unavailable. Your in-app reminder is still pending.");
    }
    const current = await this.requireDue(reminder);
    const deliveries = await this.database.reminderDeliveries.where("reminderId").equals(current.id).toArray();
    if (deliveries.some((item) => !item.deletedAt && item.attemptedAt >= current.updatedAt && !item.errorCode)) {
      throw new StorageError("conflict", "A browser alert was already requested for this reminder.");
    }
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration?.active || !registration.showNotification) {
      throw new StorageError("validation-failed", "Browser notifications are unavailable. Your in-app reminder is still pending.");
    }
    const attemptedAt = this.now();
    let errorCode: string | null = null;
    try { await registration.showNotification("Todo reminder", { body: title, tag: `todopwa-reminder-${current.id}` }); }
    catch { errorCode = "display-rejected"; }
    await this.repos.reminderDeliveries.create({ reminderId: current.id, channel: "browser-notification", attemptedAt,
      deliveredAt: null, errorCode });
    if (errorCode) throw new StorageError("write-failed", "The browser rejected the alert. Your in-app reminder is still pending.");
  }
}
