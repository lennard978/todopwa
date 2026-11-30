import "fake-indexeddb/auto";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { verifyActivationEvidence } from "../cutover/activation-verifier";
import { createTodoDatabase } from "./database";
import { runLegacyMigration } from "./migration";
import { createTodoRepositories } from "./repositories";
import { createBackup, inspectBackup, snapshotFingerprint, taskCsv, validateCollections, type Collections } from "./backup-format";
import { BackupStore } from "./backup-store";
import { readWorkspaceGeneration } from "./workspace-generation";

const instant = "2025-01-01T00:00:00.000Z";
const future = "2090-01-01T00:00:00.000Z";
const base = { createdAt: instant, updatedAt: instant, revision: 3, deletedAt: null, deletionBatchId: null };
const ordered = { ...base, order: 1000 };
const legacy = '[{"id":"destination-only","checked":false,"title":"Destination original"}]';
function fixture(): Collections {
  return {
    tasks: [{ ...ordered, id: "task", title: '=2+2, "é 🗓"', notes: "First line\nSecond line", projectId: "project",
      listId: "list", categoryId: "category", completedAt: null, dueAt: instant, priority: 4, status: "active" }],
    projects: [{ ...ordered, id: "project", name: "Project", color: null, description: null, archivedAt: instant }],
    lists: [{ ...ordered, id: "list", projectId: "project", name: "List", color: null }],
    categories: [{ ...ordered, id: "category", name: "Category", color: null }],
    subtasks: [{ ...ordered, id: "subtask", taskId: "task", title: "Step", checked: true },
      { ...ordered, id: "deleted-step", taskId: "task", title: "Old step", checked: false, deletedAt: instant, deletionBatchId: "batch" }],
    tags: [{ ...base, id: "tag", name: "Tag", normalizedName: "tag", color: null }],
    taskTags: [{ ...base, id: "link", taskId: "task", tagId: "tag" }],
    recurrenceRules: [{ ...base, id: "rule", taskId: "task", frequency: "daily", interval: 1, daysOfWeek: [], monthDay: null,
      endsAt: null, occurrenceCount: null }],
    taskOccurrences: [{ ...base, id: "occurrence", taskId: "task", recurrenceRuleId: "rule", scheduledFor: instant,
      completedAt: instant, skippedAt: null }],
    reminders: [{ ...base, id: "reminder", taskId: "task", occurrenceId: "occurrence", remindAt: instant, status: "pending" },
      { ...base, id: "future-reminder", taskId: "task", occurrenceId: null, remindAt: future, status: "pending" }],
    reminderDeliveries: [{ ...base, id: "delivery", reminderId: "reminder", channel: "browser-notification",
      attemptedAt: instant, deliveredAt: null, errorCode: "denied" }],
    activityEvents: [{ ...base, id: "activity", entityType: "task", entityId: "task", action: "edited", payload: { detail: "é" } }],
    preferences: [{ ...base, id: "preferences", locale: "de-DE", theme: "dark", weekStartsOn: 1, notificationsEnabled: false }],
    deletionBatches: [{ ...base, id: "batch", label: "Delete old step", restoredAt: null }],
  };
}
const backup = async (data = fixture()) => {
  const checked = await inspectBackup(await createBackup({ mode: "indexeddb", data }, "dark", new Date(instant)));
  if (checked.mode !== "indexeddb") throw new Error("Wrong backup mode.");
  return checked;
};
let sequence = 0;
const workspace = async () => {
  const db = createTodoDatabase({ indexedDB, IDBKeyRange, name: `backup-test-${++sequence}` });
  const repositories = createTodoRepositories(db);
  const migrated = await runLegacyMigration({ database: db, repositories, source: { read: () => legacy } });
  if (migrated.status !== "migrated") throw new Error("Migration failed.");
  const fingerprint = migrated.summary.fingerprint;
  const verify = async () => (await verifyActivationEvidence(fingerprint, { database: db, repositories })).valid;
  return { db, repositories, store: new BackupStore(db), verify };
};
const token = async (store: BackupStore) => {
  const { payload, epoch } = await store.snapshot();
  return epoch + ":" + await snapshotFingerprint(payload);
};
function firstRow<T>(rows: T[]): T {
  const row = rows[0];
  if (!row) throw new Error("Missing fixture row.");
  return row;
}

test("JSON v1 round trips every portable collection including Unicode, dates, deletion and history", async () => {
  const data = fixture();
  const checked = await backup(data);
  expect(checked.data).toEqual(data);
  expect(Object.keys(checked.counts)).toHaveLength(14);
  expect(checked.counts).toMatchObject({ subtasks: 2, taskOccurrences: 1, reminderDeliveries: 1 });
  expect(checked.theme).toBe("dark");
});

test("rejects unsupported versions, malformed JSON, bad checksums and foreign applications", async () => {
  const saved = await createBackup({ mode: "legacy", data: [] }, "system");
  await expect(inspectBackup("broken")).rejects.toThrow("not valid JSON");
  await expect(inspectBackup(saved.replace('"version":1', '"version":2'))).rejects.toThrow("Unsupported");
  await expect(inspectBackup(saved.replace('"legacy"', '"indexeddb"'))).rejects.toThrow("checksum");
  await expect(inspectBackup(saved.replace('"todopwa"', '"unknown"'))).rejects.toThrow("not a TODOPWA");
});

test("rejects duplicate IDs, missing parents and inconsistent reminder and occurrence chains", async () => {
  const data = fixture();
  const first = firstRow(data.tasks);
  expect(() => validateCollections({ ...data, tasks: [first, first] })).toThrow("Duplicate tasks ID");
  expect(() => validateCollections({ ...data, lists: [] })).toThrow("lists record");
  expect(() => validateCollections({ ...data, reminderDeliveries: [{ ...firstRow(data.reminderDeliveries), reminderId: "missing" }] }))
    .toThrow("reminders record");
  expect(() => validateCollections({ ...data, taskOccurrences: [{ ...firstRow(data.taskOccurrences), skippedAt: instant }] }))
    .toThrow("Inconsistent recurring occurrence");
  await expect(createBackup({ mode: "legacy", data: [
    { id: "same", checked: true, title: "One" }, { id: "same", checked: false, title: "Two" },
  ] }, "light")).rejects.toThrow("Duplicate task ID");
});

test("CSV quotes multiline fields, preserves UTF-8 and neutralizes spreadsheet formulas", () => {
  const csv = taskCsv({ mode: "indexeddb", data: fixture() });
  expect(csv.charCodeAt(0)).toBe(0xfeff);
  expect(csv).toContain(`"'=2+2, ""é 🗓""","First line\nSecond line"`);
  expect(csv).toContain('"Urgent"');
  expect(taskCsv({ mode: "legacy", data: [{ id: "legacy", checked: true, title: " \t+SUM(1)" }] }))
    .toContain(`"' \t+SUM(1)"`);
});

test("replacement preserves migration evidence, portable relations and generation across repeated restores", async () => {
  const { db, store, verify, repositories } = await workspace();
  try {
    const localMarker = await db.migrationRecords.toArray();
    const localMetadata = await db.applicationMetadata.toArray();
    const input = await backup();
    await store.replace(input, await token(store), verify);
    const generation = await readWorkspaceGeneration(db);
    const first = (await store.snapshot()).payload.data;
    expect(first.tasks.map(({ id }) => id)).toEqual(["task"]);
    expect(first.taskOccurrences).toMatchObject([{ id: "occurrence", completedAt: instant }]);
    expect(first.reminders).toMatchObject([{ id: "future-reminder", status: "pending" }, { id: "reminder", status: "cancelled" }]);
    expect(await db.migrationRecords.toArray()).toEqual(localMarker);
    expect(await db.applicationMetadata.bulkGet(localMetadata.map(({ id }) => id))).toEqual(localMetadata);
    expect(await verify()).toBe(true);
    expect(await db.tasks.get("destination-only")).toMatchObject({ deletedAt: expect.any(String), title: "Retired migration evidence" });
    const stale = firstRow(first.tasks);
    await store.replace(input, await token(store), verify);
    expect((await readWorkspaceGeneration(db)).epoch).not.toBe(generation.epoch);
    await expect(repositories.tasks.update(stale.id, stale.revision, { title: "Stale editor" })).rejects.toMatchObject({ code: "conflict" });
  } finally { await db.delete(); }
});

test("stale preview and aborted transaction leave the original workspace intact", async () => {
  const { db, store, verify, repositories } = await workspace();
  try {
    const expected = await token(store);
    await repositories.tasks.update("destination-only", 0, { title: "Concurrent change" });
    const input = await backup();
    await expect(store.replace(input, expected, verify)).rejects.toThrow("changed after inspection");
    const before = await store.snapshot();
    await expect(store.replace(input, await token(store), async () => false)).rejects.toThrow("did not pass");
    expect(await store.snapshot()).toEqual(before);
    expect(await verify()).toBe(true);
    await store.replace(input, await token(store), verify);
    expect((await store.snapshot()).payload.data.tasks).toHaveLength(1);
  } finally { await db.delete(); }
});
