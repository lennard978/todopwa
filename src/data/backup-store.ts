import Dexie from "dexie";
import { readCommittedMigrationState } from "./migration";
import { openTodoDatabase, type TodoDatabase } from "./database";
import { type Backup, type BackupPayload, type Collections, type PortableTable,
  canonicalCollections, portableTables, snapshotFingerprint, validateCollections } from "./backup-format";
import type { Task } from "./models";

import { markerKey, readWorkspaceGeneration } from "./workspace-generation";

export class BackupStore {
  constructor(private readonly database: TodoDatabase) {}

  private table<Table extends PortableTable>(name: Table) {
    return this.database.table<Collections[Table][number], string>(name);
  }

  private async readCollections(includeEvidence = false): Promise<Collections> {
    const entries = await Promise.all(portableTables.map(async (name) => [name, await this.table(name).toArray()]));
    const data = Object.fromEntries(entries) as Collections;
    if (!includeEvidence) {
      const ids = new Set((await readWorkspaceGeneration(this.database)).evidenceIds);
      data.tasks = data.tasks.filter(({ id }) => !ids.has(id));
    }
    return canonicalCollections(data);
  }

  async snapshot(): Promise<{ payload: BackupPayload & { mode: "indexeddb" }; epoch: string }> {
    if (!this.database.isOpen()) await openTodoDatabase(this.database);
    return this.database.transaction("r", this.database.tables, async () => ({
      payload: { mode: "indexeddb", data: await this.readCollections() },
      epoch: (await readWorkspaceGeneration(this.database)).epoch,
    }));
  }

  async replace(backup: Backup & { mode: "indexeddb" }, expected: string, verify: () => Promise<boolean>): Promise<void> {
    validateCollections(backup.data);
    if (!this.database.isOpen()) await openTodoDatabase(this.database);
    await this.database.transaction("rw", this.database.tables, async () => {
      const current = await this.readCollections();
      const generation = await readWorkspaceGeneration(this.database);
      if (generation.epoch + ":" + await Dexie.waitFor(snapshotFingerprint({ mode: "indexeddb", data: current })) !== expected) {
        throw new Error("The workspace changed after inspection. Select the backup again.");
      }
      const migration = await readCommittedMigrationState(this.database);
      if (!migration) throw new Error("Local migration evidence is missing.");
      let floor = generation.floor;
      for (const table of portableTables) {
        for (const row of current[table]) floor = Math.max(floor, row.revision);
        for (const row of backup.data[table]) floor = Math.max(floor, row.revision);
      }
      for (const item of migration.provenance) floor = Math.max(floor, item.importedRevision);
      const revision = floor + 1;
      if (!Number.isSafeInteger(revision) || revision >= Number.MAX_SAFE_INTEGER) throw new Error("The restore would exhaust safe revisions.");
      const now = new Date().toISOString();
      const existingTasks = new Map((await this.database.tasks.toArray()).map((task) => [task.id, task]));
      const restoredIds = new Set(backup.data.tasks.map(({ id }) => id));
      const evidenceIds: string[] = [];
      const stubs: Task[] = [];
      for (const { taskId } of migration.provenance) {
        if (restoredIds.has(taskId)) continue;
        const prior = existingTasks.get(taskId);
        if (!prior) throw new Error("Local migrated task evidence is missing.");
        evidenceIds.push(taskId);
        stubs.push({ id: taskId, createdAt: prior.createdAt, updatedAt: now, revision, deletedAt: now, deletionBatchId: null,
          order: 0, title: "Retired migration evidence", notes: null, status: "cancelled", priority: 0,
          projectId: null, listId: null, categoryId: null, dueAt: null, completedAt: null });
      }
      // Clear and repopulate every portable table within the same transaction.
      for (const table of portableTables) {
        const handle = this.table(table);
        await handle.clear();
        await handle.bulkAdd(backup.data[table].map((row) => ({ ...row, revision,
          ...(table === "preferences" ? { notificationsEnabled: false } : {}) })));
      }
      const expiredReminders = backup.data.reminders.filter((row) =>
        !row.deletedAt && row.status === "pending" && Date.parse(row.remindAt) <= Date.parse(now));
      await this.database.reminders.bulkPut(expiredReminders.map((row) => ({ ...row, revision, status: "cancelled" })));
      await this.database.tasks.bulkAdd(stubs);
      const previous = await this.database.applicationMetadata.where("key").equals(markerKey).first();
      await this.database.applicationMetadata.put({
        id: previous?.id ?? crypto.randomUUID(), key: markerKey, createdAt: previous?.createdAt ?? now, updatedAt: now,
        revision, deletedAt: null, deletionBatchId: null, value: { epoch: crypto.randomUUID(), evidenceIds, floor: revision },
      });
      validateCollections(await this.readCollections());
      if (!await verify()) throw new Error("The restored workspace did not pass local authority verification.");
    });
  }
}
