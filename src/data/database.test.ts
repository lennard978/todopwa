import "fake-indexeddb/auto";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import {
  TODO_DATABASE_SCHEMA,
  TODO_DATABASE_VERSION,
  TodoDatabase,
  createTodoDatabase,
  openTodoDatabase,
} from "./database";
import {
  StorageConflictError,
  StorageError,
  StorageOpenError,
  StorageValidationError,
} from "./errors";
import type { EntityCreateInput, Subtask, Task } from "./models";
import {
  createTodoRepositories,
  type RepositoryDependencies,
} from "./repositories";

const taskInput = (
  overrides: Partial<EntityCreateInput<Task>> = {}
): EntityCreateInput<Task> => ({
  title: "Test task",
  notes: null,
  status: "active",
  priority: 0,
  projectId: null,
  listId: null,
  categoryId: null,
  dueAt: null,
  completedAt: null,
  order: 1000,
  ...overrides,
});

const subtaskInput = (
  overrides: Partial<EntityCreateInput<Subtask>> = {}
): EntityCreateInput<Subtask> => ({
  taskId: "replaced-by-transaction",
  title: "Test subtask",
  checked: false,
  order: 1000,
  ...overrides,
});

const databases: TodoDatabase[] = [];
let sequence = 0;

function databaseName(): string {
  sequence += 1;
  return `todopwa-test-${sequence}`;
}

function createDependencies(ids: string[] = []): RepositoryDependencies {
  let idIndex = 0;
  let clockTick = 0;
  return {
    createId: () => ids[idIndex++] ?? `entity-${idIndex}`,
    now: () => {
      const value = new Date(Date.UTC(2026, 0, 1, 0, 0, clockTick));
      clockTick += 1;
      return value.toISOString();
    },
  };
}

function makeDatabase(name = databaseName()): TodoDatabase {
  const database = createTodoDatabase({ name, indexedDB, IDBKeyRange });
  databases.push(database);
  return database;
}

afterEach(async () => {
  const pending = databases.splice(0);
  const databaseNames = [...new Set(pending.map(({ name }) => name))];
  for (const database of pending) {
    database.close();
  }
  for (const name of databaseNames) {
    const database = createTodoDatabase({ name, indexedDB, IDBKeyRange });
    await database.delete();
  }
  vi.restoreAllMocks();
});

describe("IndexedDB foundation", () => {
  it("opens schema version 1 with every declared table and unique index", async () => {
    const database = makeDatabase();
    await openTodoDatabase(database);

    expect(database.verno).toBe(TODO_DATABASE_VERSION);
    expect(database.tables.map(({ name }) => name).sort()).toEqual(
      Object.keys(TODO_DATABASE_SCHEMA).sort()
    );
    expect(database.tags.schema.idxByName.normalizedName?.unique).toBe(true);
    expect(database.taskTags.schema.idxByName["[taskId+tagId]"]?.unique).toBe(
      true
    );
    expect(database.recurrenceRules.schema.idxByName.taskId?.unique).toBe(true);
  });

  it("creates, reads, and updates a validated task with revisions", async () => {
    const database = makeDatabase();
    const repositories = createTodoRepositories(
      database,
      createDependencies(["task-1"])
    );

    const created = await repositories.tasks.create(taskInput());
    const updated = await repositories.tasks.update(created.id, 0, {
      title: "Updated task",
    });

    expect(await repositories.tasks.get("task-1")).toEqual(updated);
    expect(updated).toMatchObject({ id: "task-1", revision: 1 });
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.updatedAt).not.toBe(created.updatedAt);
  });

  it("rejects invalid records before writing", async () => {
    const database = makeDatabase();
    const repositories = createTodoRepositories(database, createDependencies());

    await expect(
      repositories.tasks.create(taskInput({ title: "   " }))
    ).rejects.toBeInstanceOf(StorageValidationError);
    expect(await database.tasks.count()).toBe(0);
  });

  it("rejects stale revisions without overwriting a newer write", async () => {
    const name = databaseName();
    const firstDatabase = makeDatabase(name);
    const secondDatabase = makeDatabase(name);
    const first = createTodoRepositories(
      firstDatabase,
      createDependencies(["task-1"])
    );
    const second = createTodoRepositories(secondDatabase, createDependencies());
    const created = await first.tasks.create(taskInput());

    await first.tasks.update(created.id, created.revision, { title: "Winner" });
    await expect(
      second.tasks.update(created.id, created.revision, { title: "Stale" })
    ).rejects.toBeInstanceOf(StorageConflictError);
    expect((await first.tasks.get(created.id))?.title).toBe("Winner");
  });

  it("rolls back a multi-table transaction when a child write fails", async () => {
    const database = makeDatabase();
    const repositories = createTodoRepositories(
      database,
      createDependencies(["duplicate", "duplicate", "duplicate"])
    );

    await expect(
      repositories.tasks.createWithSubtasks(taskInput(), [
        subtaskInput(),
        subtaskInput({ title: "Second" }),
      ])
    ).rejects.toMatchObject<Partial<StorageError>>({
      code: "transaction-failed",
    });
    expect(await database.tasks.count()).toBe(0);
    expect(await database.subtasks.count()).toBe(0);
  });

  it("soft deletes and restores without losing the record", async () => {
    const database = makeDatabase();
    const repositories = createTodoRepositories(
      database,
      createDependencies(["task-1"])
    );
    const created = await repositories.tasks.create(taskInput());
    const deleted = await repositories.tasks.softDelete(
      created.id,
      created.revision,
      "batch-1"
    );

    expect(await repositories.tasks.list()).toEqual([]);
    expect(await repositories.tasks.list({ includeDeleted: true })).toHaveLength(
      1
    );
    const restored = await repositories.tasks.restore(
      deleted.id,
      deleted.revision
    );
    expect(restored).toMatchObject({
      deletedAt: null,
      deletionBatchId: null,
      revision: 2,
    });
  });

  it("uses stable ordering and reorders atomically", async () => {
    const database = makeDatabase();
    const repositories = createTodoRepositories(
      database,
      createDependencies(["task-b", "task-a", "task-c"])
    );
    const second = await repositories.tasks.create(
      taskInput({ title: "Second", order: 2000 })
    );
    const first = await repositories.tasks.create(
      taskInput({ title: "First", order: 1000 })
    );
    const tied = await repositories.tasks.create(
      taskInput({ title: "Tied", order: 1000 })
    );

    expect((await repositories.tasks.list()).map(({ id }) => id)).toEqual([
      first.id,
      tied.id,
      second.id,
    ]);
    const reordered = await repositories.tasks.reorder([
      { id: second.id, expectedRevision: 0 },
      { id: tied.id, expectedRevision: 0 },
      { id: first.id, expectedRevision: 0 },
    ]);
    expect(reordered.map(({ order }) => order)).toEqual([1000, 2000, 3000]);
    expect(reordered.every(({ revision }) => revision === 1)).toBe(true);
  });

  it("emits live-query changes written through another database connection", async () => {
    const name = databaseName();
    const firstDatabase = makeDatabase(name);
    const secondDatabase = makeDatabase(name);
    const first = createTodoRepositories(firstDatabase, createDependencies());
    const second = createTodoRepositories(
      secondDatabase,
      createDependencies(["cross-tab-task"])
    );
    await openTodoDatabase(firstDatabase);
    await openTodoDatabase(secondDatabase);
    let markReady: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const result = new Promise<Task[]>((resolve, reject) => {
      const timeoutId = window.setTimeout(
        () => reject(new Error("Live query did not receive the remote write.")),
        2000
      );
      const subscription = first.tasks.observe().subscribe(
        (tasks) => {
          markReady?.();
          markReady = undefined;
          if (tasks.length === 1) {
            window.clearTimeout(timeoutId);
            subscription.unsubscribe();
            resolve(tasks);
          }
        },
        reject
      );
    });

    await ready;
    await second.tasks.create(taskInput());
    await expect(result).resolves.toMatchObject([{ id: "cross-tab-task" }]);
  });

  it("wraps database open failures in an explicit storage error", async () => {
    const failingIndexedDB = {
      open: () => {
        throw new Error("synthetic open failure");
      },
    } as unknown as IDBFactory;
    const database = createTodoDatabase({
      name: databaseName(),
      indexedDB: failingIndexedDB,
      IDBKeyRange,
    });
    databases.push(database);

    await expect(openTodoDatabase(database)).rejects.toBeInstanceOf(
      StorageOpenError
    );
  });

  it("opens a newer known schema without downgrading it", async () => {
    const name = databaseName();
    const newerDatabase = makeDatabase(name);
    newerDatabase
      .version(TODO_DATABASE_VERSION + 1)
      .stores(TODO_DATABASE_SCHEMA);
    await newerDatabase.open();
    newerDatabase.close();
    const database = makeDatabase(name);

    await expect(openTodoDatabase(database)).resolves.toBeUndefined();
    expect(database.backendDB().version).toBe(
      (TODO_DATABASE_VERSION + 1) * 10
    );
  });

  it("never reads or changes legacy localStorage", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");
    const database = makeDatabase();
    const repositories = createTodoRepositories(
      database,
      createDependencies(["task-1"])
    );

    await repositories.tasks.create(taskInput());
    await repositories.tasks.list();

    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
  });
});
