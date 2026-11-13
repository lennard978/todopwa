import "fake-indexeddb/auto";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { createTodoDatabase, type TodoDatabase } from "./database";
import {
  LegacyMigrationController,
  type MigrationPreview,
} from "./migration-controller";
import type { EntityCreateInput, Task } from "./models";
import {
  createTodoRepositories,
  type RepositoryDependencies,
  type TodoRepositories,
} from "./repositories";

let sequence = 0;
let rawSource: string | null;
let database: TodoDatabase;
let repositories: TodoRepositories;
let controller: LegacyMigrationController;

const taskInput = (
  overrides: Partial<EntityCreateInput<Task>> = {}
): EntityCreateInput<Task> => ({
  title: "Existing",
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

function dependencies(): RepositoryDependencies {
  let id = 0;
  return {
    createId: () => `controller-${sequence}-${++id}`,
    now: () => "2026-04-01T00:00:00.000Z",
  };
}

function makeController(
  targetDatabase = database,
  targetRepositories = repositories,
  beforeCommit?: () => void
) {
  return new LegacyMigrationController({
    source: { read: () => rawSource },
    database: targetDatabase,
    repositories: targetRepositories,
    configuration: {
      crypto,
      clock: () => "2026-04-01T00:00:00.000Z",
      ...(beforeCommit ? { beforeCommit } : {}),
    },
  });
}

async function readyPreview(): Promise<MigrationPreview> {
  const result = await controller.preview();
  if (result.status !== "preview-ready") {
    throw new Error("Expected a migration preview.");
  }
  return result.preview;
}

beforeEach(() => {
  sequence += 1;
  rawSource = JSON.stringify([
    { id: "valid", checked: false, title: "Valid" },
    { checked: true, title: "Salvage" },
    { id: "bad", checked: "invalid", title: "Quarantine" },
  ]);
  database = createTodoDatabase({
    name: `todopwa-controller-${sequence}`,
    indexedDB,
    IDBKeyRange,
  });
  repositories = createTodoRepositories(database, dependencies());
  controller = makeController();
});

afterEach(async () => {
  database.close();
  await database.delete();
});

describe("controlled migration workflow", () => {
  it("produces an accurate preview without writing migration data", async () => {
    const preview = await readyPreview();
    expect(preview).toMatchObject({
      sourceCount: 3,
      validCount: 1,
      salvageableCount: 1,
      quarantinedCount: 1,
      importableCount: 2,
      preservation: {
        originalSourceUnchanged: true,
        rawSnapshotOnExecution: true,
        completedTimestampUnknown: true,
        inboxUsesNullListId: true,
      },
    });
    expect(await database.tasks.count()).toBe(0);
    expect(await database.applicationMetadata.count()).toBe(0);
    expect(await database.migrationRecords.count()).toBe(0);
  });

  it("requires explicit confirmation", async () => {
    const preview = await readyPreview();
    await expect(
      controller.confirmAndExecute({
        confirmed: false,
        previewFingerprint: preview.fingerprint,
      })
    ).resolves.toEqual({ status: "confirmation-required" });
    expect(await database.tasks.count()).toBe(0);
  });

  it("refuses execution when the source changes after preview", async () => {
    const preview = await readyPreview();
    rawSource = JSON.stringify([
      { id: "changed", checked: false, title: "Changed" },
    ]);
    await expect(
      controller.confirmAndExecute({
        confirmed: true,
        previewFingerprint: preview.fingerprint,
      })
    ).resolves.toMatchObject({ status: "preview-stale" });
    expect(await database.tasks.count()).toBe(0);
  });

  it("executes only after confirmation and returns verification recovery", async () => {
    const preview = await readyPreview();
    const result = await controller.confirmAndExecute({
      confirmed: true,
      previewFingerprint: preview.fingerprint,
    });
    expect(result).toMatchObject({
      status: "executed",
      migration: {
        status: "migrated",
        summary: { importedCount: 2, quarantinedCount: 1 },
      },
      recovery: {
        committed: true,
        snapshotPreserved: true,
        verificationPreserved: true,
        rollback: { eligible: true },
        destructiveRollbackAvailable: false,
      },
    });
  });

  it("returns atomic migration failure information", async () => {
    controller = makeController(database, repositories, () => {
      throw new DOMException("synthetic quota", "QuotaExceededError");
    });
    const preview = await readyPreview();
    const result = await controller.confirmAndExecute({
      confirmed: true,
      previewFingerprint: preview.fingerprint,
    });
    expect(result).toMatchObject({
      status: "executed",
      migration: { status: "failed", error: { code: "quota-exceeded" } },
      recovery: { committed: false },
    });
    expect(await database.tasks.count()).toBe(0);
  });

  it("handles repeated confirmation idempotently", async () => {
    const preview = await readyPreview();
    const request = {
      confirmed: true,
      previewFingerprint: preview.fingerprint,
    } as const;
    const first = await controller.confirmAndExecute(request);
    const second = await controller.confirmAndExecute(request);
    expect(first).toMatchObject({
      status: "executed",
      migration: { status: "migrated" },
    });
    expect(second).toMatchObject({
      status: "executed",
      migration: { status: "already-migrated" },
    });
    expect(await database.tasks.count()).toBe(2);
  });

  it("reports legacy and deterministic replacement collisions", async () => {
    const analysis = await controller.inspectLegacySource();
    const replacement = analysis?.plans[1]?.replacementIdBase;
    await repositories.tasks.createPersisted({
      id: "valid",
      ...taskInput(),
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      revision: 0,
      deletedAt: null,
      deletionBatchId: null,
    });
    await repositories.tasks.createPersisted({
      id: replacement ?? "unexpected",
      ...taskInput({ title: "Replacement collision", order: 2000 }),
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      revision: 0,
      deletedAt: null,
      deletionBatchId: null,
    });
    const preview = await readyPreview();
    expect(preview.collisions).toEqual([
      { sourceIndex: 0, requestedId: "valid", kind: "legacy-id" },
      {
        sourceIndex: 1,
        requestedId: replacement,
        kind: "replacement-id",
      },
    ]);
  });

  it("reports recovery conflicts after an imported task is edited", async () => {
    const preview = await readyPreview();
    await controller.confirmAndExecute({
      confirmed: true,
      previewFingerprint: preview.fingerprint,
    });
    await repositories.tasks.update("valid", 0, { title: "Edited" });
    await expect(controller.getRecoveryReport()).resolves.toMatchObject({
      committed: true,
      conflicts: [{ taskId: "valid", reason: "modified" }],
      rollback: { eligible: false },
      destructiveRollbackAvailable: false,
    });
  });

  it("detects legacy source changes without reconciling them", async () => {
    const preview = await readyPreview();
    expect(await controller.detectSourceChange(preview.fingerprint)).toBe(
      "unchanged"
    );
    rawSource = JSON.stringify([]);
    expect(await controller.detectSourceChange(preview.fingerprint)).toBe(
      "changed"
    );
    expect(await database.tasks.count()).toBe(0);
  });

  it("preserves a confirmed malformed source without importing tasks", async () => {
    rawSource = "{";
    const preview = await readyPreview();
    expect(preview.fatal).toBe(true);

    const result = await controller.confirmAndExecute({
      confirmed: true,
      previewFingerprint: preview.fingerprint,
    });

    expect(result.status).toBe("executed");
    if (result.status !== "executed") return;
    expect(result.migration.status).toBe("invalid-source");
    expect(await database.tasks.count()).toBe(0);
    expect(await database.applicationMetadata.count()).toBe(3);
    expect(await database.migrationRecords.toArray()).toEqual([
      expect.objectContaining({ status: "failed" }),
    ]);
  });

  it("propagates live-query changes across controller database connections", async () => {
    const secondDatabase = createTodoDatabase({
      name: database.name,
      indexedDB,
      IDBKeyRange,
    });
    const secondRepositories = createTodoRepositories(
      secondDatabase,
      dependencies()
    );
    const secondController = makeController(secondDatabase, secondRepositories);
    await database.open();
    await secondDatabase.open();
    const observed = new Promise<Task[]>((resolve, reject) => {
      const timeout = window.setTimeout(
        () => reject(new Error("Cross-tab migration observation timed out.")),
        2000
      );
      const subscription = secondRepositories.tasks.observe().subscribe(
        (tasks) => {
          if (tasks.length === 2) {
            window.clearTimeout(timeout);
            subscription.unsubscribe();
            resolve(tasks);
          }
        },
        reject
      );
    });
    const preview = await readyPreview();
    await controller.confirmAndExecute({
      confirmed: true,
      previewFingerprint: preview.fingerprint,
    });
    await expect(observed).resolves.toHaveLength(2);
    await expect(secondController.getRecoveryReport()).resolves.toMatchObject({
      committed: true,
    });
    secondDatabase.close();
  });
});
