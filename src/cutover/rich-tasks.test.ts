import "fake-indexeddb/auto";
import { createTodoDatabase, type TodoDatabase } from "../data/database";
import { createTodoRepositories } from "../data/repositories";
import { dateStatus, emptyDetails, linkVersions, localCalendarDate, validDateOnly, type TaskDetails } from "../task-details";
import { IndexedDbTaskAdapter } from "./indexeddb-task-adapter";

let database: TodoDatabase;
let repositories: ReturnType<typeof createTodoRepositories>;
let adapter: IndexedDbTaskAdapter;
let databaseNumber = 0;

const rich: TaskDetails = {
  notes: "Résumé\n第二行 <b>literal</b>",
  priority: 3,
  dueDate: "2028-02-29",
  tags: [{ id: null, name: "Café" }, { id: null, name: "CAFE\u0301" }, { id: null, name: "仕事" }],
};

beforeEach(() => {
  database = createTodoDatabase({ name: `rich-task-test-${++databaseNumber}` });
  let number = 0;
  repositories = createTodoRepositories(database, {
    now: () => "2026-01-01T00:00:00.000Z",
    createId: () => `fixture-${++number}`,
  });
  adapter = new IndexedDbTaskAdapter(database, repositories);
});

afterEach(async () => { database.close(); await database.delete(); });

test("atomically saves Unicode details and unique assignments, and can remove and reassign them", async () => {
  const created = await adapter.createDetailed(" Details ", rich);
  const read = await adapter.readDetails(created.id);
  expect(read?.task).toMatchObject({ title: "Details", notes: rich.notes, priority: 3, dueAt: "2028-02-29T00:00:00.000Z" });
  expect(read?.snapshot.tags.map(({ name }) => name)).toEqual(["Café", "仕事"]);
  expect(read?.snapshot.links).toHaveLength(2);
  const completed = await adapter.toggle(created);
  const removed = await adapter.saveDetails(created.id, completed.revision, linkVersions(await repositories.taskTags.list(), created.id),
    "Details", emptyDetails);
  expect(removed).toMatchObject({ status: "completed", completedAt: completed.completedAt, notes: null, priority: 0, dueAt: null });
  expect(await repositories.taskTags.list()).toHaveLength(0);
  const cafe = (await repositories.tags.list()).find(({ normalizedName }) => normalizedName === "café");
  if (!cafe) throw new Error("Expected the original tag to remain available.");
  await adapter.saveDetails(created.id, removed.revision, "[]", "Details", { ...emptyDetails, tags: [{ id: cafe.id, name: cafe.name }] });
  const links = await repositories.taskTags.list({ includeDeleted: true });
  expect(links).toHaveLength(2);
  expect(links.filter((link) => link.deletedAt === null)).toEqual([expect.objectContaining({ tagId: cafe.id })]);
});

test("a late IndexedDB write failure rolls back the task, new tags and assignments", async () => {
  database.taskTags.hook("creating", () => { throw new DOMException("Synthetic failure", "QuotaExceededError"); });
  await expect(adapter.createDetailed("Atomic create", rich)).rejects.toMatchObject({ code: "quota-exceeded" });
  expect(await repositories.tasks.list()).toEqual([]);
  expect(await repositories.tags.list()).toEqual([]);
  expect(await repositories.taskTags.list()).toEqual([]);
});

test("a late assignment failure rolls back detail edits and removed links", async () => {
  const task = await adapter.createDetailed("Original", { ...emptyDetails, tags: [{ id: null, name: "Keep" }] });
  const links = await repositories.taskTags.list();
  database.taskTags.hook("creating", () => { throw new DOMException("Synthetic failure", "AbortError"); });
  await expect(adapter.saveDetails(task.id, task.revision, linkVersions(links, task.id), "Changed", rich))
    .rejects.toMatchObject({ code: "transaction-failed" });
  expect(await repositories.tasks.get(task.id)).toEqual(task);
  expect(await repositories.taskTags.list()).toEqual(links);
  expect((await repositories.tags.list()).map(({ name }) => name)).toEqual(["Keep"]);
});

test("rejects both stale task revisions and out-of-band assignment changes", async () => {
  const task = await adapter.create("Original");
  const changed = await adapter.rename(task.id, task.revision, "Another tab");
  await expect(adapter.saveDetails(task.id, task.revision, "[]", "Stale", rich)).rejects.toMatchObject({ code: "conflict" });
  const tag = await repositories.tags.create({ name: "Other", normalizedName: "other", color: null });
  const link = await repositories.taskTags.create({ taskId: task.id, tagId: tag.id });
  await expect(adapter.saveDetails(task.id, changed.revision, "[]", "Stale links", rich)).rejects.toMatchObject({ code: "conflict" });
  expect(await repositories.tasks.get(task.id)).toEqual(changed);
  expect(await repositories.taskTags.list()).toEqual([link]);
});

test("validates Gregorian dates and treats deadlines as a calendar date across midnight and DST", async () => {
  expect(validDateOnly("2028-02-29")).toBe(true);
  expect(validDateOnly("2100-02-29")).toBe(false);
  expect(validDateOnly("2026-04-31")).toBe(false);
  expect(validDateOnly("0000-01-01")).toBe(false);
  expect(validDateOnly("2026-03-08")).toBe(true);
  expect(validDateOnly("2026-11-01")).toBe(true);
  const dayBefore = localCalendarDate(new Date(2026, 2, 7, 23, 59));
  const today = localCalendarDate(new Date(2026, 2, 8, 0, 1));
  expect(dateStatus("2026-03-08", false, dayBefore)).toBe("");
  expect(dateStatus("2026-03-08", false, today)).toBe("Due today");
  expect(dateStatus("2026-03-08", false, "2026-03-09")).toBe("Overdue");
  expect(dateStatus("2026-03-08", true, "2026-03-09")).toBe("");
  await expect(adapter.createDetailed("Invalid date", { ...emptyDetails, dueDate: "2026-02-29" })).rejects.toMatchObject({ code: "validation-failed" });
});

test("validates, edits, completes, reopens, reorders and cascades subtasks without rewriting the parent", async () => {
  const parent = await adapter.createDetailed("Parent", rich);
  const first = await adapter.addSubtask(parent.id, "  東京  ");
  const second = await adapter.addSubtask(parent.id, "Other");
  const edited = await adapter.updateSubtask(first, { title: "Café" });
  expect(edited.title).toBe("Café");
  const checked = await adapter.updateSubtask(edited, { checked: true });
  await expect(adapter.updateSubtask(edited, { checked: false })).rejects.toMatchObject({ code: "conflict" });
  expect((await adapter.updateSubtask(checked, { checked: false })).checked).toBe(false);
  const snapshot = await repositories.subtasks.list();
  await adapter.moveSubtask(parent.id, snapshot, 0, 1);
  expect((await repositories.subtasks.list()).map(({ id }) => id)).toEqual([second.id, first.id]);
  await expect(adapter.moveSubtask(parent.id, snapshot, 0, 1)).rejects.toMatchObject({ code: "conflict" });
  expect(await repositories.tasks.get(parent.id)).toEqual(parent);
  const current = (await repositories.subtasks.list()).find(({ id }) => id === first.id);
  if (!current) throw new Error("Expected the reordered subtask.");
  await adapter.deleteSubtask(current);
  expect(await repositories.subtasks.list()).toHaveLength(1);
  await adapter.delete(parent);
  expect(await repositories.subtasks.list()).toHaveLength(0);
  await expect(adapter.addSubtask(parent.id, "Orphan")).rejects.toMatchObject({ code: "not-found" });
});

test("rejects stale move snapshots and rolls back a failed second write", async () => {
  const first = await adapter.create("First");
  const second = await adapter.create("Second");
  const snapshot = await adapter.list();
  database.tasks.hook("updating", (_changes, id) => {
    if (id === first.id) throw new DOMException("Synthetic failure", "QuotaExceededError");
  });
  await expect(adapter.moveTask(snapshot, 0, 1)).rejects.toMatchObject({ code: "quota-exceeded" });
  expect(await adapter.list()).toEqual(snapshot);
  await adapter.toggle(second);
  await expect(adapter.moveTask(snapshot, 0, 1)).rejects.toMatchObject({ code: "conflict" });
  expect((await adapter.list()).map(({ id }) => id)).toEqual([second.id, first.id]);
});
