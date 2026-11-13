import "fake-indexeddb/auto";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { createTodoDatabase, type TodoDatabase } from "./database";
import {
  analyzeLegacySource,
  checkRollbackEligibility,
  classifyLegacySourceChange,
  createLegacyStorageReader,
  detectMigrationConflicts,
  isPreviouslyMigratedTask,
  LEGACY_MIGRATION_ID,
  readCommittedMigrationState,
  runLegacyMigration,
  sha256Fingerprint,
  type MigrationConfiguration,
  type MigrationProvenance,
} from "./migration";
import type { EntityCreateInput, Task } from "./models";
import {
  createTodoRepositories,
  type RepositoryDependencies,
  type TodoRepositories,
} from "./repositories";

let sequence = 0;
let database: TodoDatabase;
let repositories: TodoRepositories;
let originalSource: string | null;

const cryptoProvider: Pick<Crypto, "subtle"> = crypto;
const baseConfiguration: MigrationConfiguration = {
  crypto: cryptoProvider,
  clock: () => "2026-03-01T00:00:00.000Z",
};

const taskInput = (
  overrides: Partial<EntityCreateInput<Task>> = {}
): EntityCreateInput<Task> => ({
  title: "Existing task",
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

beforeEach(() => {
  sequence += 1;
  let id = 0;
  const dependencies: RepositoryDependencies = {
    createId: () => `migration-test-${sequence}-${++id}`,
    now: () => "2026-03-01T00:00:00.000Z",
  };
  database = createTodoDatabase({
    name: `todopwa-migration-${sequence}`,
    indexedDB,
    IDBKeyRange,
  });
  repositories = createTodoRepositories(database, dependencies);
  originalSource = null;
});

afterEach(async () => {
  database.close();
  await database.delete();
});

function source(raw: string | null) {
  originalSource = raw;
  return { read: () => raw };
}

function migrate(
  raw: string | null,
  configuration: MigrationConfiguration = baseConfiguration
) {
  return runLegacyMigration({
    source: source(raw),
    database,
    repositories,
    configuration,
  });
}

async function migrationProvenance(): Promise<MigrationProvenance[]> {
  const marker = await database.migrationRecords
    .where("migrationKey")
    .equals(LEGACY_MIGRATION_ID)
    .first();
  return (marker?.details.provenance ?? []) as MigrationProvenance[];
}

describe("legacy migration engine", () => {
  it("does nothing when the legacy key is missing", async () => {
    await expect(migrate(null)).resolves.toEqual({ status: "no-source" });
    expect(await database.tasks.count()).toBe(0);
    expect(await database.migrationRecords.count()).toBe(0);
  });

  it("preserves empty malformed source and commits no tasks", async () => {
    const result = await migrate("");
    expect(result.status).toBe("invalid-source");
    expect(await database.tasks.count()).toBe(0);
    expect(await database.applicationMetadata.count()).toBe(3);
    expect((await database.migrationRecords.toArray())[0]).toMatchObject({
      status: "failed",
      migrationKey: LEGACY_MIGRATION_ID,
    });
  });

  it("migrates an empty array as a verified zero-record import", async () => {
    const result = await migrate("[]");
    expect(result).toMatchObject({
      status: "migrated",
      summary: { sourceCount: 0, importedCount: 0 },
    });
  });

  it("preserves valid IDs, titles, completion, Inbox placement, and order", async () => {
    const raw = JSON.stringify([
      { id: "first", checked: false, title: "  First title  " },
      { id: "second", checked: true, title: "Second title" },
    ]);
    const result = await migrate(raw);
    expect(result.status).toBe("migrated");
    await expect(readCommittedMigrationState(database)).resolves.toMatchObject({
      summary: {
        batchId: expect.stringContaining(LEGACY_MIGRATION_ID),
      },
      provenance: [{ taskId: "first" }, { taskId: "second" }],
    });
    expect(await repositories.tasks.list()).toEqual([
      expect.objectContaining({
        id: "first",
        title: "  First title  ",
        status: "active",
        listId: null,
        order: 1000,
        completedAt: null,
      }),
      expect.objectContaining({
        id: "second",
        title: "Second title",
        status: "completed",
        listId: null,
        order: 2000,
        completedAt: null,
      }),
    ]);
  });

  it("generates deterministic replacements for duplicate and invalid IDs", async () => {
    const raw = JSON.stringify([
      { id: "same", checked: false, title: "One" },
      { id: "same", checked: true, title: "Two" },
      { checked: false, title: "Three" },
    ]);
    const first = await analyzeLegacySource(raw, baseConfiguration);
    const second = await analyzeLegacySource(raw, baseConfiguration);
    expect(first.plans.map(({ replacementIdBase }) => replacementIdBase)).toEqual(
      second.plans.map(({ replacementIdBase }) => replacementIdBase)
    );
    await migrate(raw);
    const tasks = await repositories.tasks.list();
    expect(tasks).toHaveLength(3);
    expect(new Set(tasks.map(({ id }) => id)).size).toBe(3);
    expect(tasks[0]?.id).toBe("same");
  });

  it("classifies whitespace and invalid fields without fabricating values", async () => {
    const raw = JSON.stringify([
      { id: "space", checked: false, title: "   " },
      { id: "title", checked: false, title: 42 },
      { id: "checked", checked: "yes", title: "Title" },
      { id: "extra", checked: false, title: "Kept", legacy: true },
    ]);
    const result = await migrate(raw);
    expect(result).toMatchObject({
      status: "migrated",
      summary: {
        sourceCount: 4,
        importedCount: 1,
        quarantinedCount: 3,
        salvageableCount: 1,
      },
    });
    expect((await repositories.tasks.list())[0]?.id).toBe("extra");
  });

  it("preserves malformed and non-array JSON snapshots with indexed issues", async () => {
    for (const raw of ["{bad", JSON.stringify({ id: "not-array" })]) {
      const isolated = createTodoDatabase({
        name: `invalid-source-${sequence}-${raw.length}`,
        indexedDB,
        IDBKeyRange,
      });
      const isolatedRepositories = createTodoRepositories(isolated, {
        createId: () => "unused",
        now: () => "2026-03-01T00:00:00.000Z",
      });
      const result = await runLegacyMigration({
        source: { read: () => raw },
        database: isolated,
        repositories: isolatedRepositories,
        configuration: baseConfiguration,
      });
      expect(result.status).toBe("invalid-source");
      const snapshot = (await isolated.applicationMetadata.toArray()).find(
        ({ key }) => key.includes(":source:")
      );
      expect(snapshot?.value).toMatchObject({ raw });
      isolated.close();
      await isolated.delete();
    }
  });

  it("handles a large valid source without changing identities", async () => {
    const records = Array.from({ length: 1000 }, (_, index) => ({
      id: `large-${index}`,
      checked: index % 2 === 0,
      title: `Task ${index}`,
    }));
    const result = await migrate(JSON.stringify(records));
    expect(result).toMatchObject({
      status: "migrated",
      summary: { importedCount: 1000, quarantinedCount: 0 },
    });
    expect(await database.tasks.count()).toBe(1000);
  }, 15_000);

  it("computes stable browser-compatible SHA-256 fingerprints", async () => {
    await expect(sha256Fingerprint("abc", cryptoProvider)).resolves.toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });

  it("treats formatting-only raw source changes as changed fingerprints", async () => {
    const compact = '[{"id":"one","checked":false,"title":"One"}]';
    const formatted = '[\n  {"id":"one","checked":false,"title":"One"}\n]';
    const compactHash = await sha256Fingerprint(compact, cryptoProvider);
    const formattedHash = await sha256Fingerprint(formatted, cryptoProvider);
    expect(compactHash).not.toBe(formattedHash);
    expect(classifyLegacySourceChange(compactHash, formattedHash)).toBe(
      "changed"
    );
  });

  it("is idempotent for repeated and concurrent migration attempts", async () => {
    const raw = JSON.stringify([{ id: "one", checked: false, title: "One" }]);
    const [first, second] = await Promise.all([migrate(raw), migrate(raw)]);
    expect([first.status, second.status].sort()).toEqual([
      "already-migrated",
      "migrated",
    ]);
    expect(await database.tasks.count()).toBe(1);
  });

  it("preserves unrelated tasks when a legacy ID collides", async () => {
    await repositories.tasks.createPersisted({
      id: "collision",
      ...taskInput(),
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
      revision: 0,
      deletedAt: null,
      deletionBatchId: null,
    });
    const result = await migrate(
      JSON.stringify([{ id: "collision", checked: true, title: "Legacy" }])
    );
    expect(result).toMatchObject({
      status: "migrated",
      summary: { importedCount: 1, salvageableCount: 1 },
    });
    expect((await database.tasks.get("collision"))?.title).toBe("Existing task");
    expect(await database.tasks.count()).toBe(2);
  });

  it("reports a collision on a deterministic replacement ID", async () => {
    const raw = JSON.stringify([{ checked: false, title: "No ID" }]);
    const analysis = await analyzeLegacySource(raw, baseConfiguration);
    const replacementId = analysis.plans[0]?.replacementIdBase;
    expect(replacementId).toBeDefined();
    await repositories.tasks.createPersisted({
      id: replacementId ?? "unexpected",
      ...taskInput(),
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
      revision: 0,
      deletedAt: null,
      deletionBatchId: null,
    });
    const result = await migrate(raw);
    expect(result.status).toBe("migrated");
    const issues = (await database.applicationMetadata.toArray()).find(
      ({ key }) => key.includes(":issues:")
    )?.value as Array<{ code: string }>;
    expect(issues).toContainEqual(
      expect.objectContaining({ code: "indexeddb-id-collision" })
    );
  });

  it("rolls back tasks, metadata, and marker after a late abort", async () => {
    const result = await migrate(
      JSON.stringify([{ id: "abort", checked: false, title: "Abort" }]),
      {
        ...baseConfiguration,
        beforeCommit: () => {
          throw new DOMException("synthetic abort", "AbortError");
        },
      }
    );
    expect(result).toMatchObject({
      status: "failed",
      error: { code: "transaction-failed" },
    });
    expect(await database.tasks.count()).toBe(0);
    expect(await database.applicationMetadata.count()).toBe(0);
    expect(await database.migrationRecords.count()).toBe(0);
  });

  it("reports quota failures explicitly and rolls back", async () => {
    const result = await migrate(
      JSON.stringify([{ id: "quota", checked: false, title: "Quota" }]),
      {
        ...baseConfiguration,
        beforeCommit: () => {
          throw new DOMException("synthetic quota", "QuotaExceededError");
        },
      }
    );
    expect(result).toMatchObject({
      status: "failed",
      error: { code: "quota-exceeded" },
    });
    expect(await database.tasks.count()).toBe(0);
  });

  it("retries safely after a rolled-back migration", async () => {
    const raw = JSON.stringify([
      { id: "retry", checked: false, title: "Retry" },
    ]);
    const failed = await migrate(raw, {
      ...baseConfiguration,
      beforeCommit: () => {
        throw new DOMException("synthetic abort", "AbortError");
      },
    });
    expect(failed.status).toBe("failed");
    const retried = await migrate(raw);
    expect(retried.status).toBe("migrated");
    expect(await database.tasks.count()).toBe(1);
  });

  it("returns an explicit failure when the database cannot open", async () => {
    const failingDatabase = createTodoDatabase({
      name: `failing-migration-${sequence}`,
      indexedDB: {
        open: () => {
          throw new Error("synthetic open failure");
        },
      } as unknown as IDBFactory,
      IDBKeyRange,
    });
    const failingRepositories = createTodoRepositories(failingDatabase, {
      createId: () => "unused",
      now: () => "2026-03-01T00:00:00.000Z",
    });
    const result = await runLegacyMigration({
      source: {
        read: () => JSON.stringify([{ id: "one", checked: false, title: "One" }]),
      },
      database: failingDatabase,
      repositories: failingRepositories,
      configuration: baseConfiguration,
    });
    expect(result).toMatchObject({
      status: "failed",
      error: { code: "open-failed" },
    });
    failingDatabase.close();
  });

  it("detects changed legacy sources without importing old-tab writes", async () => {
    const firstRaw = JSON.stringify([
      { id: "one", checked: false, title: "One" },
    ]);
    const secondRaw = JSON.stringify([
      { id: "one", checked: true, title: "Changed by old tab" },
    ]);
    const first = await migrate(firstRaw);
    const second = await migrate(secondRaw);
    expect(first.status).toBe("migrated");
    expect(second.status).toBe("source-changed");
    expect((await repositories.tasks.get("one"))?.title).toBe("One");
    expect(
      classifyLegacySourceChange(
        await sha256Fingerprint(firstRaw, cryptoProvider),
        await sha256Fingerprint(secondRaw, cryptoProvider)
      )
    ).toBe("changed");
  });

  it("detects IndexedDB edits and refuses rollback eligibility", async () => {
    const raw = JSON.stringify([{ id: "one", checked: false, title: "One" }]);
    await migrate(raw);
    const provenance = await migrationProvenance();
    expect(isPreviouslyMigratedTask("one", provenance)).toBe(true);
    await expect(checkRollbackEligibility(repositories, provenance)).resolves.toEqual({
      eligible: true,
      conflicts: [],
    });
    await repositories.tasks.update("one", 0, { title: "Edited in IndexedDB" });
    await expect(detectMigrationConflicts(repositories, provenance)).resolves.toEqual([
      { taskId: "one", sourceIndex: 0, reason: "modified" },
    ]);
    await expect(checkRollbackEligibility(repositories, provenance)).resolves.toMatchObject({
      eligible: false,
    });
  });

  it("refuses rollback eligibility when an imported task is missing", async () => {
    const raw = JSON.stringify([{ id: "one", checked: false, title: "One" }]);
    await migrate(raw);
    const provenance = await migrationProvenance();
    await database.tasks.delete("one");
    await expect(checkRollbackEligibility(repositories, provenance)).resolves.toEqual({
      eligible: false,
      conflicts: [{ taskId: "one", sourceIndex: 0, reason: "missing" }],
    });
  });

  it("never mutates the provided legacy source", async () => {
    const raw = JSON.stringify([{ id: "one", checked: false, title: "One" }]);
    await migrate(raw);
    expect(originalSource).toBe(raw);
  });

  it("reads only the configured key through an injected storage adapter", async () => {
    const raw = JSON.stringify([
      { id: "adapter", checked: false, title: "Adapter" },
    ]);
    const getItem = vi.fn((key: string) => (key === "items" ? raw : null));
    const result = await runLegacyMigration({
      source: createLegacyStorageReader({ getItem }),
      database,
      repositories,
      configuration: baseConfiguration,
    });
    expect(result.status).toBe("migrated");
    expect(getItem).toHaveBeenCalledExactlyOnceWith("items");
  });

  it("has no database or storage side effects merely by importing the module", () => {
    expect(database.isOpen()).toBe(false);
    expect(localStorage.getItem("items")).toBeNull();
  });
});
