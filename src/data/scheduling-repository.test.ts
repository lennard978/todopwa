import "fake-indexeddb/auto";
import { createTodoDatabase, type TodoDatabase } from "./database";
import { createTodoRepositories } from "./repositories";
import { IndexedDbTaskAdapter } from "../cutover/indexeddb-task-adapter";
import { DISABLED_SCHEDULE, localReminderInstant, projectSchedule, type ScheduleFields } from "../scheduling";

let database: TodoDatabase;
let repos: ReturnType<typeof createTodoRepositories>;
let adapter: IndexedDbTaskAdapter;
let sequence = 0;
const now = () => "2026-12-01T15:00:00.000Z";
const fields: ScheduleFields = { frequency: "daily", interval: 1, daysOfWeek: [], monthDay: null, endsAt: null, occurrenceCount: null };

beforeEach(() => {
  database = createTodoDatabase({ name: `calendar-test-${++sequence}` });
  repos = createTodoRepositories(database);
  adapter = new IndexedDbTaskAdapter(database, repos, now);
});
afterEach(async () => { database.close(); await database.delete(); });

test("concurrent generation is idempotent and occurrence completion leaves the parent and history intact", async () => {
  const task = await adapter.create("Daily note", undefined, "2026-11-28");
  const api = adapter.scheduling;
  await api.apply({ type: "rule", task, current: undefined, fields });
  await Promise.all([api.generate("2026-11-28", "2026-12-04"), api.generate("2026-11-28", "2026-12-04")]);
  const instances = await repos.taskOccurrences.list();
  expect(instances).toHaveLength(7);
  const occurrence = instances.find((row) => row.scheduledFor.startsWith("2026-12-01"));
  const rule = (await repos.recurrenceRules.list())[0];
  if (!occurrence || !rule) throw new Error("Expected saved schedule and occurrence.");
  await api.apply({ type: "occurrence", occurrence, operation: "complete" });
  expect(await repos.tasks.get(task.id)).toEqual(task);
  await expect(api.apply({ type: "occurrence", occurrence, operation: "reopen" })).rejects.toMatchObject({ code: "conflict" });
  await api.apply({ type: "rule", task, current: rule, fields: { ...fields, endsAt: DISABLED_SCHEDULE } });
  await expect(api.apply({ type: "rule", task, current: rule, fields })).rejects.toMatchObject({ code: "conflict" });
  const after = { rules: await repos.recurrenceRules.list(), occurrences: await repos.taskOccurrences.list(), reminders: [] };
  expect(projectSchedule([task], after).rows).toEqual([task, expect.objectContaining({ id: occurrence.id, status: "completed", completedAt: now() })]);
});

test("generation rolls back earlier inserts if a later create fails", async () => {
  const task = await adapter.create("Atomic note", undefined, "2026-11-28");
  const api = adapter.scheduling;
  await api.apply({ type: "rule", task, current: undefined, fields });
  database.taskOccurrences.hook("creating", (_id, row) => {
    if (row.scheduledFor.startsWith("2026-11-29")) throw new DOMException("Synthetic failure", "QuotaExceededError");
  });
  await expect(api.generate("2026-11-28", "2026-12-04")).rejects.toMatchObject({ code: "quota-exceeded" });
  expect(await repos.taskOccurrences.list()).toEqual([]);
});

test("reminder revisions reject stale edits and acknowledgement is distinct from a browser delivery", async () => {
  const task = await adapter.create("Reminder note");
  const api = adapter.scheduling;
  await api.apply({ type: "reminder", task, current: undefined, date: "2026-11-29T09:30" });
  const first = (await repos.reminders.list())[0];
  if (!first) throw new Error("Expected the reminder.");
  expect(first.remindAt).toBe(localReminderInstant("2026-11-29T09:30"));
  await api.apply({ type: "reminder", task, current: first, date: "2026-11-30T08:00" });
  await expect(api.apply({ type: "reminder", task, current: first, date: "" })).rejects.toMatchObject({ code: "conflict" });
  const updated = await repos.reminders.get(first.id);
  if (!updated) throw new Error("Expected the reminder.");
  expect(updated.status).toBe("pending");
  await api.apply({ type: "dismiss", reminder: updated, title: task.title });
  await expect(api.apply({ type: "dismiss", reminder: updated, title: task.title })).rejects.toMatchObject({ code: "conflict" });
  expect((await repos.reminders.get(first.id))?.status).toBe("delivered");
  expect(await repos.reminderDeliveries.list()).toEqual([]);
  const delivered = await repos.reminders.get(first.id);
  if (!delivered) throw new Error("Expected the delivered reminder.");
  await api.apply({ type: "reminder", task, current: delivered, date: "" });
  expect((await repos.reminders.get(first.id))?.status).toBe("cancelled");
});
