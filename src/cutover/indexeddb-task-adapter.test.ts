import "fake-indexeddb/auto";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { createTodoDatabase, type TodoDatabase } from "../data/database";
import { StorageError } from "../data/errors";
import type { Task } from "../data/models";
import {
  createTodoRepositories,
  type TodoRepositories,
} from "../data/repositories";
import { IndexedDbTaskAdapter } from "./indexeddb-task-adapter";

let sequence = 0;
let database: TodoDatabase;
let repositories: TodoRepositories;
let adapter: IndexedDbTaskAdapter;

beforeEach(() => {
  sequence += 1;
  database = createTodoDatabase({ name: `cutover-adapter-${sequence}`, indexedDB, IDBKeyRange });
  let id = 0;
  repositories = createTodoRepositories(database, {
    createId: () => `task-${++id}`,
    now: () => "2026-06-01T00:00:00.000Z",
  });
  adapter = new IndexedDbTaskAdapter(database, repositories, () => "2026-06-02T00:00:00.000Z");
});

afterEach(async () => {
  database.close();
  await database.delete();
});

describe("IndexedDbTaskAdapter", () => {
  it("creates trimmed Inbox tasks at the beginning", async () => {
    const first = await adapter.create(" First ");
    const second = await adapter.create("Second");
    expect(first).toMatchObject({ title: "First", listId: null, status: "active" });
    expect((await adapter.list()).map(({ id }) => id)).toEqual([second.id, first.id]);
  });

  it("rejects whitespace-only tasks", async () => {
    await expect(adapter.create("   ")).rejects.toMatchObject({ code: "validation-failed" });
  });

  it("completes and reopens tasks with revision checks", async () => {
    const task = await adapter.create("Toggle");
    const completed = await adapter.toggle(task);
    expect(completed).toMatchObject({ status: "completed", revision: 1, completedAt: "2026-06-02T00:00:00.000Z" });
    await expect(adapter.toggle(task)).rejects.toMatchObject({ code: "conflict" });
    await expect(adapter.toggle(completed)).resolves.toMatchObject({ status: "active", completedAt: null, revision: 2 });
  });

  it("soft deletes individual tasks", async () => {
    const task = await adapter.create("Delete");
    await adapter.delete(task);
    expect(await adapter.list()).toEqual([]);
    expect(await repositories.tasks.list({ includeDeleted: true })).toHaveLength(1);
  });

  it("clears the visible list atomically", async () => {
    const first = await adapter.create("First");
    const second = await adapter.create("Second");
    await adapter.clear([first, second]);
    expect(await adapter.list()).toEqual([]);
  });

  it("rolls back clear when a stale revision is encountered", async () => {
    const first = await adapter.create("First");
    const second = await adapter.create("Second");
    await adapter.toggle(second);
    await expect(adapter.clear([first, second])).rejects.toBeInstanceOf(StorageError);
    expect((await adapter.list()).map(({ title }) => title).sort()).toEqual(["First", "Second"]);
  });

  it("reorders tasks deterministically", async () => {
    const first = await adapter.create("First");
    const second = await adapter.create("Second");
    await adapter.reorder([first, second]);
    expect((await adapter.list()).map(({ title }) => title)).toEqual(["First", "Second"]);
  });

  it("observes changes from a second database connection", async () => {
    const secondDatabase = createTodoDatabase({ name: database.name, indexedDB, IDBKeyRange });
    const secondRepositories = createTodoRepositories(secondDatabase);
    const secondAdapter = new IndexedDbTaskAdapter(secondDatabase, secondRepositories);
    await database.open();
    await secondDatabase.open();
    const observed = new Promise<Task[]>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("observation timed out")), 2000);
      const stop = secondAdapter.observe((tasks) => {
        if (tasks.length === 1) {
          window.clearTimeout(timeout);
          stop();
          resolve(tasks);
        }
      }, reject);
    });
    await adapter.create("Cross tab");
    await expect(observed).resolves.toHaveLength(1);
    secondDatabase.close();
  });
});
