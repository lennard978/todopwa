import { createTodoDatabase, type TodoDatabase } from "./database";
import { LegacyMigrationController } from "./migration-controller";
import { runLegacyMigration } from "./migration";
import type { EntityCreateInput, Task } from "./models";
import {
  createTodoRepositories,
  type RepositoryDependencies,
  type TodoRepositories,
} from "./repositories";

interface Evidence {
  name: string;
  passed: boolean;
  detail: string;
}

const mainDatabaseName = "todopwa-browser-migration-verification";
const concurrentDatabaseName = `${mainDatabaseName}-concurrent`;
const abortDatabaseName = `${mainDatabaseName}-abort`;
const crossTabDatabaseName = `${mainDatabaseName}-cross-tab`;
const stageKey = "todopwa-browser-harness-stage";
const evidenceKey = "todopwa-browser-harness-evidence";
const sourceKey = "todopwa-browser-harness-source";
const controlChannelName = "todopwa-browser-harness-control";

const statusElement = document.querySelector<HTMLDivElement>("#status");
const reportElement = document.querySelector<HTMLPreElement>("#report");
const runButton = document.querySelector<HTMLButtonElement>("#run");
const cleanupButton = document.querySelector<HTMLButtonElement>("#cleanup");

if (!statusElement || !reportElement || !runButton || !cleanupButton) {
  throw new Error("Migration harness elements are missing.");
}

const statusOutput = statusElement;
const reportOutput = reportElement;
const runControl = runButton;
const cleanupControl = cleanupButton;

let evidence: Evidence[] = [];
let idSequence = 0;

const now = () => "2026-05-01T00:00:00.000Z";

function dependencies(): RepositoryDependencies {
  return {
    createId: () => `browser-harness-${++idSequence}`,
    now,
  };
}

function createContext(name: string): {
  database: TodoDatabase;
  repositories: TodoRepositories;
} {
  const database = createTodoDatabase({ name });
  return {
    database,
    repositories: createTodoRepositories(database, dependencies()),
  };
}

function taskInput(
  overrides: Partial<EntityCreateInput<Task>> = {}
): EntityCreateInput<Task> {
  return {
    title: "Existing browser task",
    notes: null,
    status: "active",
    priority: 0,
    projectId: null,
    listId: null,
    categoryId: null,
    dueAt: null,
    completedAt: null,
    order: 9000,
    ...overrides,
  };
}

function record(name: string, condition: boolean, detail: string): void {
  evidence.push({ name, passed: condition, detail });
  if (!condition) throw new Error(`${name}: ${detail}`);
}

function render(status: string): void {
  statusOutput.textContent = status;
  reportOutput.textContent = JSON.stringify(
    {
      origin: location.origin,
      productionOriginAccessed: false,
      passed: evidence.every(({ passed }) => passed),
      checks: evidence,
    },
    null,
    2
  );
}

async function deleteDatabase(name: string): Promise<void> {
  const database = createTodoDatabase({ name });
  database.close();
  await database.delete();
}

async function phaseOne(): Promise<void> {
  evidence = [];
  render("Running native IndexedDB migration checks…");
  const observer = window.open(
    "about:blank",
    "todopwa-migration-observer",
    "width=700,height=600"
  );
  record(
    "Isolated cross-tab observer opened",
    observer !== null,
    "A separate same-origin Chromium window was created."
  );

  await Promise.all([
    deleteDatabase(mainDatabaseName),
    deleteDatabase(concurrentDatabaseName),
    deleteDatabase(abortDatabaseName),
    deleteDatabase(crossTabDatabaseName),
  ]);
  if (observer) {
    observer.location.href = `/migration-harness.html?observer=${encodeURIComponent(crossTabDatabaseName)}`;
  }
  const context = createContext(mainDatabaseName);
  await context.database.open();
  await context.repositories.tasks.createPersisted({
    id: "collision",
    ...taskInput(),
    createdAt: now(),
    updatedAt: now(),
    revision: 0,
    deletedAt: null,
    deletionBatchId: null,
  });

  const syntheticSource = JSON.stringify([
    { id: "active", checked: false, title: "Active task" },
    { id: "complete", checked: true, title: "Completed task" },
    { id: "duplicate", checked: false, title: "First duplicate" },
    { id: "duplicate", checked: true, title: "Second duplicate" },
    { checked: false, title: "Missing ID" },
    { id: "collision", checked: true, title: "Collision import" },
    { id: "invalid", checked: "yes", title: "Quarantined" },
  ]);
  localStorage.setItem("items", syntheticSource);
  sessionStorage.setItem(sourceKey, syntheticSource);
  const controller = new LegacyMigrationController({
    source: { read: () => localStorage.getItem("items") },
    database: context.database,
    repositories: context.repositories,
    configuration: { crypto, clock: now },
  });

  const previewResult = await controller.preview();
  if (previewResult.status !== "preview-ready") {
    throw new Error("Expected preview-ready result.");
  }
  const preview = previewResult.preview;
  record("Preview counts", preview.importableCount === 6 && preview.quarantinedCount === 1, "Six importable and one quarantined record were reported.");
  record("Preview collision reporting", preview.collisions.some(({ requestedId }) => requestedId === "collision"), "Existing IndexedDB collision was reported.");
  record("Preview has no migration writes", (await context.database.migrationRecords.count()) === 0 && (await context.database.applicationMetadata.count()) === 0, "Preview created no migration records or metadata.");
  const confirmationRequired = await controller.confirmAndExecute({
    confirmed: false,
    previewFingerprint: preview.fingerprint,
  });
  record("Confirmation required", confirmationRequired.status === "confirmation-required", "Execution was refused without confirmation.");

  localStorage.setItem("items", JSON.stringify([]));
  const stale = await controller.confirmAndExecute({
    confirmed: true,
    previewFingerprint: preview.fingerprint,
  });
  record("Changed preview refused", stale.status === "preview-stale", "A changed source fingerprint required a new preview.");
  localStorage.setItem("items", syntheticSource);

  const executed = await controller.confirmAndExecute({
    confirmed: true,
    previewFingerprint: preview.fingerprint,
  });
  if (executed.status !== "executed") throw new Error("Migration did not execute.");
  record("Migration committed", executed.migration.status === "migrated", "Confirmed migration committed.");
  const tasks = await context.repositories.tasks.list();
  const imported = tasks.filter(({ id }) => id !== "collision");
  record("Valid IDs preserved", imported.some(({ id }) => id === "active") && imported.some(({ id }) => id === "complete"), "Valid source IDs survived.");
  record("Completion preserved", imported.find(({ id }) => id === "complete")?.status === "completed", "Completed state survived.");
  record("Inbox and unknown completion timestamp", imported.every(({ listId }) => listId === null) && imported.find(({ id }) => id === "complete")?.completedAt === null, "All imports use Inbox and unknown completedAt.");
  record("Ordering preserved", imported.map(({ order }) => order).join(",") === "1000,2000,3000,4000,5000,6000", "Source indexes map to stable order values.");
  record("Duplicate and missing IDs replaced", imported.filter(({ id }) => id.startsWith("legacy-")).length >= 2, "Deterministic legacy IDs were generated.");
  record("Existing collision preserved", (await context.database.tasks.get("collision"))?.title === "Existing browser task" && tasks.some(({ title }) => title === "Collision import"), "Existing record was not overwritten.");
  record("Quarantine reported", executed.migration.status === "migrated" && executed.migration.summary.quarantinedCount === 1, "Invalid checked value was quarantined.");
  record("Raw localStorage unchanged", localStorage.getItem("items") === syntheticSource, "Original synthetic source remains byte-for-byte unchanged.");

  const repeated = await controller.confirmAndExecute({
    confirmed: true,
    previewFingerprint: preview.fingerprint,
  });
  record("Repeated migration idempotent", repeated.status === "executed" && repeated.migration.status === "already-migrated" && (await context.database.tasks.count()) === 7, "Repeated confirmation added no records.");

  const concurrentContext = createContext(concurrentDatabaseName);
  const concurrentController = new LegacyMigrationController({
    source: { read: () => syntheticSource },
    database: concurrentContext.database,
    repositories: concurrentContext.repositories,
    configuration: { crypto, clock: now },
  });
  const concurrentPreview = await concurrentController.preview();
  if (concurrentPreview.status !== "preview-ready") throw new Error("Concurrent preview unavailable.");
  const concurrentResults = await Promise.all([
    concurrentController.confirmAndExecute({ confirmed: true, previewFingerprint: concurrentPreview.preview.fingerprint }),
    concurrentController.confirmAndExecute({ confirmed: true, previewFingerprint: concurrentPreview.preview.fingerprint }),
  ]);
  record("Concurrent migration serialized", concurrentResults.filter((result) => result.status === "executed" && result.migration.status === "migrated").length === 1 && (await concurrentContext.database.tasks.count()) === 6, "One concurrent attempt imported and one observed the committed marker.");
  concurrentContext.database.close();

  const abortContext = createContext(abortDatabaseName);
  const abortResult = await runLegacyMigration({
    source: { read: () => syntheticSource },
    database: abortContext.database,
    repositories: abortContext.repositories,
    configuration: {
      crypto,
      clock: now,
      beforeCommit: () => {
        throw new DOMException("Browser interruption", "AbortError");
      },
    },
  });
  record("Interrupted migration rolled back", abortResult.status === "failed" && (await abortContext.database.tasks.count()) === 0 && (await abortContext.database.migrationRecords.count()) === 0, "No partial tasks or marker survived an abort.");
  abortContext.database.close();

  await context.repositories.tasks.update("active", 0, { title: "Edited in IndexedDB" });
  localStorage.setItem("items", JSON.stringify([{ id: "active", checked: false, title: "Old tab overwrite" }]));
  const changedResult = await runLegacyMigration({
    source: { read: () => localStorage.getItem("items") },
    database: context.database,
    repositories: context.repositories,
    configuration: { crypto, clock: now },
  });
  record("Old-tab change detected", changedResult.status === "source-changed" && (await context.database.tasks.get("active"))?.title === "Edited in IndexedDB", "Changed legacy source did not overwrite the IndexedDB edit.");
  const recovery = await controller.getRecoveryReport();
  record("Rollback conflict detected", !recovery.rollback.eligible && recovery.conflicts.some(({ taskId }) => taskId === "active"), "Edited imported task blocks rollback.");
  localStorage.setItem("items", syntheticSource);

  context.database.close();
  sessionStorage.setItem(evidenceKey, JSON.stringify(evidence));
  sessionStorage.setItem(stageKey, "reload");
  location.reload();
}

async function waitForObserver(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let migrationStarted = false;
    const timeout = window.setTimeout(
      () => reject(new Error("Cross-tab observer did not report migration.")),
      5000
    );
    const listener = (event: MessageEvent<unknown>) => {
      if (event.origin !== location.origin || typeof event.data !== "object" || event.data === null) return;
      const message = event.data as { type?: string };
      if (message.type === "observer-ready" && !migrationStarted) {
        migrationStarted = true;
        const crossContext = createContext(crossTabDatabaseName);
        const crossController = new LegacyMigrationController({
          source: { read: () => JSON.stringify([{ id: "cross-tab", checked: false, title: "Cross tab" }]) },
          database: crossContext.database,
          repositories: crossContext.repositories,
          configuration: { crypto, clock: now },
        });
        void crossController.preview().then((preview) => {
          if (preview.status === "preview-ready") {
            void crossController.confirmAndExecute({ confirmed: true, previewFingerprint: preview.preview.fingerprint });
          }
        });
      }
      if (message.type === "observer-migration-seen") {
        window.clearTimeout(timeout);
        window.removeEventListener("message", listener);
        resolve();
      }
    };
    window.addEventListener("message", listener);
  });
}

async function phaseTwo(): Promise<void> {
  evidence = JSON.parse(sessionStorage.getItem(evidenceKey) ?? "[]") as Evidence[];
  render("Verifying persistence after browser reload…");
  const context = createContext(mainDatabaseName);
  await context.database.open();
  record("Tasks survive reload", (await context.database.tasks.count()) === 7, "Native IndexedDB tasks persisted across reload.");
  record("Migration metadata survives reload", (await context.database.migrationRecords.count()) === 1 && (await context.database.applicationMetadata.count()) === 4, "Marker, snapshot, issues, provenance, and verification persisted.");
  record("localStorage survives reload unchanged", localStorage.getItem("items") === sessionStorage.getItem(sourceKey), "Synthetic legacy source remained unchanged after reload.");
  await waitForObserver();
  record("Cross-tab migration observed", true, "A second same-origin Chromium window observed committed migration tasks through liveQuery.");
  context.database.close();
  sessionStorage.removeItem(stageKey);
  render("PASS — browser migration verification complete");
}

async function observerMode(databaseName: string): Promise<void> {
  runControl.hidden = true;
  cleanupControl.hidden = true;
  const context = createContext(databaseName);
  await context.database.open();
  const sendReady = window.setInterval(() => {
    window.opener?.postMessage({ type: "observer-ready" }, location.origin);
  }, 400);
  const subscription = context.repositories.tasks.observe().subscribe((tasks) => {
    if (tasks.some(({ id }) => id === "cross-tab")) {
      window.clearInterval(sendReady);
      window.opener?.postMessage({ type: "observer-migration-seen" }, location.origin);
      render("Observer PASS — cross-tab migration seen");
      subscription.unsubscribe();
    }
  });
  const control = new BroadcastChannel(controlChannelName);
  control.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.data === "close-observer") {
      context.database.close();
      control.close();
      window.close();
    }
  });
  render("Observer ready");
}

async function cleanup(): Promise<void> {
  const control = new BroadcastChannel(controlChannelName);
  control.postMessage("close-observer");
  control.close();
  await Promise.all([
    deleteDatabase(mainDatabaseName),
    deleteDatabase(concurrentDatabaseName),
    deleteDatabase(abortDatabaseName),
    deleteDatabase(crossTabDatabaseName),
  ]);
  localStorage.removeItem("items");
  sessionStorage.removeItem(stageKey);
  sessionStorage.removeItem(evidenceKey);
  sessionStorage.removeItem(sourceKey);
  render("Cleanup complete — synthetic browser data removed");
}

runControl.addEventListener("click", () => {
  void phaseOne().catch((error: unknown) => {
    render(`FAIL — ${error instanceof Error ? error.message : String(error)}`);
  });
});
cleanupControl.addEventListener("click", () => {
  void cleanup().catch((error: unknown) => {
    render(`Cleanup failed — ${error instanceof Error ? error.message : String(error)}`);
  });
});

const observerName = new URLSearchParams(location.search).get("observer");
if (observerName) {
  void observerMode(observerName);
} else if (sessionStorage.getItem(stageKey) === "reload") {
  void phaseTwo().catch((error: unknown) => {
    render(`FAIL — ${error instanceof Error ? error.message : String(error)}`);
  });
}
