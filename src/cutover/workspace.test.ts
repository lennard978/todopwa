import "fake-indexeddb/auto";
import { createTodoDatabase, type TodoDatabase } from "../data/database";
import { createTodoRepositories } from "../data/repositories";
import { emptyDetails } from "../task-details";
import { inTaskScope, projectCounts, type WorkspaceFields } from "../workspaces";
import { IndexedDbTaskAdapter } from "./indexeddb-task-adapter";

let db: TodoDatabase;
let repositories: ReturnType<typeof createTodoRepositories>;
let adapter: IndexedDbTaskAdapter;
let sequence = 0;
const fields = (name: string, projectId: string | null = null): WorkspaceFields =>
  ({ name, projectId, description: "", color: "" });

beforeEach(() => {
  db = createTodoDatabase({ name: `workspace-test-${++sequence}` });
  repositories = createTodoRepositories(db);
  adapter = new IndexedDbTaskAdapter(db, repositories);
});
afterEach(async () => { db.close(); await db.delete(); });

async function setup() {
  const first = await repositories.projects.create({ name: "Plan α", description: "Work", color: null, archivedAt: null, order: 1000 });
  const second = await repositories.projects.create({ name: "Plan β", description: null, color: null, archivedAt: null, order: 2000 });
  const list = await repositories.lists.create({ name: "Sprint", projectId: first.id, color: null, order: 1000 });
  const unrelated = await repositories.lists.create({ name: "Separate", projectId: second.id, color: null, order: 1000 });
  return { first, second, list, unrelated };
}

test("moves a task into a list and back to permanent Inbox while retaining rich data and children", async () => {
  const { first, list } = await setup();
  const category = await repositories.categories.create({ name: "Design", color: null, order: 1000 });
  const details = { ...emptyDetails, notes: "Plan details", priority: 4 as const };
  const task = await adapter.createDetailed("Task", details);
  const child = await adapter.addSubtask(task.id, "Child");
  const complete = await adapter.toggle(task);
  const moved = await adapter.saveDetails(task.id, complete.revision, "[]", task.title, details, { listId: list.id, categoryId: category.id });
  expect(moved).toMatchObject({ id: task.id, createdAt: task.createdAt, status: "completed", notes: details.notes,
    priority: 4, projectId: first.id, listId: list.id, categoryId: category.id });
  expect(projectCounts([moved]).get(first.id)).toEqual({ active: 0, completed: 1 });
  await adapter.workspace({ type: "delete", kind: "category", record: category });
  const unassigned = await repositories.tasks.get(task.id);
  if (!unassigned) throw new Error("Expected the categorized task.");
  expect(unassigned.categoryId).toBeNull();
  const inbox = await adapter.saveDetails(task.id, unassigned.revision, "[]", task.title, details, { listId: null, categoryId: null });
  expect(inTaskScope(inbox, { kind: "inbox" })).toBe(true);
  expect(inbox.projectId).toBeNull();
  expect(await repositories.subtasks.get(child.id)).toEqual(child);
});

test("updates list ownership and child tasks atomically, rejecting stale edits and category failures", async () => {
  const { first, second, list } = await setup();
  const task = await adapter.create("Task", { listId: list.id, categoryId: null });
  await expect(repositories.lists.update(list.id, list.revision, { projectId: second.id })).rejects.toMatchObject({ code: "integrity" });
  await adapter.workspace({ type: "save", kind: "list", record: list, fields: fields("New sprint", second.id) });
  const changed = await repositories.tasks.get(task.id);
  expect(changed).toMatchObject({ projectId: second.id, listId: list.id, revision: task.revision + 1 });
  await expect(adapter.workspace({ type: "save", kind: "list", record: list, fields: fields("Old draft", first.id) }))
    .rejects.toMatchObject({ code: "conflict" });
  await expect(adapter.create("Invalid category", { listId: list.id, categoryId: "missing" })).rejects.toMatchObject({ code: "integrity" });
  expect(await adapter.list()).toEqual([changed]);
});

test("project deletion preserves lists and tasks, then list deletion moves tasks to Inbox", async () => {
  const { first, list } = await setup();
  const task = await adapter.create("Keep", { listId: list.id, categoryId: null });
  await adapter.workspace({ type: "delete", kind: "project", record: first });
  const detached = await repositories.lists.get(list.id);
  if (!detached) throw new Error("Expected the detached list.");
  expect(detached).toMatchObject({ projectId: null, deletedAt: null });
  expect(await repositories.tasks.get(task.id)).toMatchObject({ projectId: null, listId: list.id, deletedAt: null });
  await adapter.workspace({ type: "delete", kind: "list", record: detached });
  expect(await repositories.tasks.get(task.id)).toMatchObject({ projectId: null, listId: null, deletedAt: null });
});

test("archiving blocks new placements, restoring reopens the scope, and clear checks current scope only", async () => {
  const { first, list, unrelated } = await setup();
  await adapter.workspace({ type: "archive", project: first });
  await expect(adapter.create("Blocked", { listId: list.id, categoryId: null })).rejects.toMatchObject({ code: "validation-failed" });
  const archived = await repositories.projects.get(first.id);
  if (!archived) throw new Error("Expected the archived project.");
  await adapter.workspace({ type: "archive", project: archived });
  const one = await adapter.create("Scoped", { listId: list.id, categoryId: null });
  const other = await adapter.create("Other", { listId: unrelated.id, categoryId: null });
  await expect(adapter.clear([], { kind: "list", id: list.id })).rejects.toMatchObject({ code: "conflict" });
  await adapter.clear([one], { kind: "list", id: list.id });
  expect(await adapter.list()).toEqual([other]);
});

test("rolls back a late list move failure", async () => {
  const { first, second, list } = await setup();
  const task = await adapter.create("Keep", { listId: list.id, categoryId: null });
  db.tasks.hook("updating", () => { throw new DOMException("Synthetic failure", "QuotaExceededError"); });
  await expect(adapter.workspace({ type: "save", kind: "list", record: list, fields: fields("Draft", second.id) }))
    .rejects.toMatchObject({ code: "quota-exceeded" });
  expect(await repositories.lists.get(list.id)).toMatchObject({ name: list.name, projectId: first.id });
  expect(await repositories.tasks.get(task.id)).toEqual(task);
});
