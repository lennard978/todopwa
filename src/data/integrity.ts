import type { Table } from "dexie";
import type { TodoDatabase } from "./database";
import {
  StorageConflictError,
  StorageIntegrityError,
  StorageNotFoundError,
} from "./errors";
import type {
  ActivityEvent,
  DeletionBatch,
  EntityFields,
  PersistedEntity,
  Reminder,
  Task,
} from "./models";
import {
  activityEventSchema,
  applicationMetadataSchema,
  categorySchema,
  deletionBatchSchema,
  migrationRecordSchema,
  projectSchema,
  recurrenceRuleSchema,
  reminderDeliverySchema,
  reminderSchema,
  subtaskSchema,
  tagSchema,
  taskListSchema,
  taskOccurrenceSchema,
  taskSchema,
  taskTagSchema,
  userPreferencesSchema,
} from "./schemas";

export interface IntegrityDependencies {
  now: () => string;
  createId: () => string;
}

type CandidateMap = Map<string, PersistedEntity>;

const activityTables: Record<ActivityEvent["entityType"], string> = {
  task: "tasks",
  subtask: "subtasks",
  project: "projects",
  list: "lists",
  category: "categories",
  tag: "tags",
  reminder: "reminders",
};

const activityEntityTypes = new Map(
  Object.entries(activityTables).map(([entityType, tableName]) => [
    tableName,
    entityType as ActivityEvent["entityType"],
  ])
);

export class RelationshipIntegrityManager {
  constructor(
    private readonly database: TodoDatabase,
    private readonly dependencies: IntegrityDependencies
  ) {}

  async validate(tableName: string, entity: EntityFields): Promise<void> {
    await this.validateWithCandidates(
      tableName,
      entity as PersistedEntity,
      new Map()
    );
  }

  async validateTogether(
    entities: Array<{ tableName: string; entity: EntityFields }>
  ): Promise<void> {
    const candidates = new Map<string, PersistedEntity>();
    for (const { tableName, entity } of entities) {
      candidates.set(
        this.key(tableName, entity.id),
        entity as PersistedEntity
      );
    }
    for (const { tableName, entity } of entities) {
      await this.validateWithCandidates(
        tableName,
        entity as PersistedEntity,
        candidates
      );
    }
  }

  async softDelete<T extends EntityFields>(
    tableName: string,
    id: string,
    expectedRevision: number,
    requestedBatchId?: string
  ): Promise<T> {
    return this.database.transaction("rw", this.database.tables, async () => {
      if (tableName === "deletionBatches") {
        throw new StorageIntegrityError(
          id,
          "Deletion batches are permanent audit records and cannot be deleted."
        );
      }
      const root = await this.getRequired(tableName, id);
      this.assertRevision(root, expectedRevision);
      if (root.deletedAt !== null) {
        throw new StorageIntegrityError(id, "Record is already deleted.");
      }
      const batch = requestedBatchId
        ? await this.getOrCreateBatch(requestedBatchId, `Delete ${tableName}:${id}`)
        : await this.createBatch(`Delete ${tableName}:${id}`);
      const candidates = await this.buildDeleteCandidates(
        tableName,
        root,
        batch.id
      );
      await this.writeCandidates(candidates);
      return candidates.get(this.key(tableName, id)) as unknown as T;
    });
  }

  async restore<T extends EntityFields>(
    tableName: string,
    id: string,
    expectedRevision: number
  ): Promise<T> {
    return this.database.transaction("rw", this.database.tables, async () => {
      const root = await this.getRequired(tableName, id);
      this.assertRevision(root, expectedRevision);
      if (root.deletedAt === null) {
        return root as unknown as T;
      }

      const candidates = new Map<string, PersistedEntity>();
      if (root.deletionBatchId) {
        for (const table of this.database.tables) {
          if (table.name === "deletionBatches") continue;
          const related = await this.entityTable(table.name)
            .where("deletionBatchId")
            .equals(root.deletionBatchId)
            .toArray();
          for (const entity of related) {
            candidates.set(
              this.key(table.name, entity.id),
              this.restoreCandidate(table.name, entity)
            );
          }
        }
      } else {
        candidates.set(this.key(tableName, id), this.restoreCandidate(tableName, root));
      }

      for (const [candidateKey, candidate] of candidates) {
        const candidateTable = candidateKey.slice(0, candidateKey.indexOf(":"));
        await this.validateWithCandidates(candidateTable, candidate, candidates);
      }
      await this.writeCandidates(candidates);
      if (root.deletionBatchId) {
        const batch = await this.database.deletionBatches.get(root.deletionBatchId);
        if (batch) {
          await this.database.deletionBatches.put(
            deletionBatchSchema.parse({
              ...batch,
              restoredAt: this.dependencies.now(),
              updatedAt: this.dependencies.now(),
              revision: batch.revision + 1,
            })
          );
        }
      }
      return candidates.get(this.key(tableName, id)) as unknown as T;
    });
  }

  private async validateWithCandidates(
    tableName: string,
    entity: PersistedEntity,
    candidates: CandidateMap
  ): Promise<void> {
    if (entity.deletedAt !== null) return;
    if (entity.deletionBatchId !== null) {
      await this.requireActive("deletionBatches", entity.deletionBatchId, candidates);
    }

    switch (tableName) {
      case "tasks": {
        const task = entity as Task;
        const project = task.projectId
          ? await this.requireActive("projects", task.projectId, candidates)
          : undefined;
        const list = task.listId
          ? await this.requireActive("lists", task.listId, candidates)
          : undefined;
        if (task.categoryId) {
          await this.requireActive("categories", task.categoryId, candidates);
        }
        if (list && "projectId" in list && list.projectId !== task.projectId) {
          throw new StorageIntegrityError(
            task.id,
            "Task projectId must match its list projectId."
          );
        }
        if (project && list === undefined && task.listId !== null) {
          throw new StorageIntegrityError(task.id, "Task list is invalid.");
        }
        break;
      }
      case "lists": {
        if ("projectId" in entity && entity.projectId) {
          await this.requireActive("projects", entity.projectId, candidates);
        }
        const list = taskListSchema.parse(entity);
        const stored = await this.database.lists.get(list.id);
        if (stored && stored.projectId !== list.projectId) {
          const children = await this.database.tasks.where("listId").equals(list.id).toArray();
          if (children.some((task) => {
            const candidate = (candidates.get(this.key("tasks", task.id)) ?? task) as Task;
            return candidate.deletedAt === null && candidate.listId === list.id && candidate.projectId !== list.projectId;
          })) throw new StorageIntegrityError(list.id, "Move the list and its tasks in one transaction.");
        }
        break;
      }
      case "subtasks":
        if ("taskId" in entity) {
          await this.requireActive("tasks", entity.taskId, candidates);
        }
        break;
      case "taskTags":
        if ("taskId" in entity && "tagId" in entity) {
          await this.requireActive("tasks", entity.taskId, candidates);
          await this.requireActive("tags", entity.tagId, candidates);
        }
        break;
      case "recurrenceRules":
        if ("taskId" in entity) {
          await this.requireActive("tasks", entity.taskId, candidates);
        }
        break;
      case "taskOccurrences":
        if ("taskId" in entity && "recurrenceRuleId" in entity) {
          await this.requireActive("tasks", entity.taskId, candidates);
          const rule = await this.requireActive(
            "recurrenceRules",
            entity.recurrenceRuleId,
            candidates
          );
          if (!("taskId" in rule) || rule.taskId !== entity.taskId) {
            throw new StorageIntegrityError(
              entity.id,
              "Task occurrence must belong to the recurrence rule's task."
            );
          }
        }
        break;
      case "reminders": {
        const reminder = entity as Reminder;
        await this.requireActive("tasks", reminder.taskId, candidates);
        if (reminder.occurrenceId) {
          const occurrence = await this.requireActive(
            "taskOccurrences",
            reminder.occurrenceId,
            candidates
          );
          if (!("taskId" in occurrence) || occurrence.taskId !== reminder.taskId) {
            throw new StorageIntegrityError(
              reminder.id,
              "Reminder occurrence must belong to the reminder's task."
            );
          }
        }
        break;
      }
      case "reminderDeliveries":
        if ("reminderId" in entity) {
          const reminder = (await this.requireActive(
            "reminders",
            entity.reminderId,
            candidates
          )) as Reminder;
          await this.requireActive("tasks", reminder.taskId, candidates);
          if (reminder.occurrenceId) {
            await this.requireActive(
              "taskOccurrences",
              reminder.occurrenceId,
              candidates
            );
          }
        }
        break;
      case "activityEvents": {
        const event = entity as ActivityEvent;
        await this.requireActive(
          activityTables[event.entityType],
          event.entityId,
          candidates
        );
        break;
      }
    }
  }

  private async requireActive(
    tableName: string,
    id: string,
    candidates: CandidateMap
  ): Promise<PersistedEntity> {
    const candidate = candidates.get(this.key(tableName, id));
    const entity = candidate ?? (await this.entityTable(tableName).get(id));
    if (!entity || entity.deletedAt !== null) {
      throw new StorageIntegrityError(
        id,
        `Referenced ${tableName} record ${id} does not exist or is deleted.`
      );
    }
    return entity;
  }

  private async buildDeleteCandidates(
    tableName: string,
    root: PersistedEntity,
    batchId: string
  ): Promise<CandidateMap> {
    const candidates = new Map<string, PersistedEntity>();
    const add = (name: string, entity: PersistedEntity) => {
      if (entity.deletedAt === null) {
        candidates.set(this.key(name, entity.id), this.deleteCandidate(name, entity, batchId));
      }
    };
    add(tableName, root);

    const tasks = new Map<string, Task>();
    if (tableName === "tasks") tasks.set(root.id, root as Task);
    if (tableName === "projects") {
      for (const list of await this.database.lists.where("projectId").equals(root.id).toArray()) {
        add("lists", list);
      }
      for (const task of await this.database.tasks.where("projectId").equals(root.id).toArray()) {
        tasks.set(task.id, task);
      }
    }
    if (tableName === "lists") {
      for (const task of await this.database.tasks.where("listId").equals(root.id).toArray()) {
        tasks.set(task.id, task);
      }
    }
    if (tableName === "categories") {
      for (const task of await this.database.tasks.where("categoryId").equals(root.id).toArray()) {
        if (task.deletedAt === null) {
          candidates.set(
            this.key("tasks", task.id),
            taskSchema.parse({
              ...task,
              categoryId: null,
              updatedAt: this.dependencies.now(),
              revision: task.revision + 1,
            })
          );
        }
      }
    }
    if (tableName === "tags") {
      for (const link of await this.database.taskTags.where("tagId").equals(root.id).toArray()) {
        add("taskTags", link);
      }
    }

    for (const task of tasks.values()) {
      add("tasks", task);
      for (const child of await this.database.subtasks.where("taskId").equals(task.id).toArray()) add("subtasks", child);
      for (const child of await this.database.taskTags.where("taskId").equals(task.id).toArray()) add("taskTags", child);
      for (const child of await this.database.recurrenceRules.where("taskId").equals(task.id).toArray()) add("recurrenceRules", child);
      for (const child of await this.database.taskOccurrences.where("taskId").equals(task.id).toArray()) add("taskOccurrences", child);
      const reminders = await this.database.reminders.where("taskId").equals(task.id).toArray();
      for (const reminder of reminders) {
        add("reminders", reminder);
        for (const delivery of await this.database.reminderDeliveries.where("reminderId").equals(reminder.id).toArray()) add("reminderDeliveries", delivery);
      }
    }
    if (tableName === "reminders") {
      for (const delivery of await this.database.reminderDeliveries.where("reminderId").equals(root.id).toArray()) add("reminderDeliveries", delivery);
    }
    const occurrences = new Map<string, PersistedEntity>();
    if (tableName === "recurrenceRules") {
      for (const occurrence of await this.database.taskOccurrences.where("recurrenceRuleId").equals(root.id).toArray()) {
        occurrences.set(occurrence.id, occurrence);
      }
    }
    if (tableName === "taskOccurrences") occurrences.set(root.id, root);
    for (const occurrence of occurrences.values()) {
      add("taskOccurrences", occurrence);
      const reminders = await this.database.reminders.where("occurrenceId").equals(occurrence.id).toArray();
      for (const reminder of reminders) {
        add("reminders", reminder);
        for (const delivery of await this.database.reminderDeliveries.where("reminderId").equals(reminder.id).toArray()) add("reminderDeliveries", delivery);
      }
    }

    for (const [candidateKey, candidate] of [...candidates]) {
      const candidateTable = candidateKey.slice(0, candidateKey.indexOf(":"));
      const entityType = activityEntityTypes.get(candidateTable);
      if (!entityType) continue;
      const events = await this.database.activityEvents
        .where("[entityType+entityId]")
        .equals([entityType, candidate.id])
        .toArray();
      for (const event of events) add("activityEvents", event);
    }
    return candidates;
  }

  private deleteCandidate(
    tableName: string,
    entity: PersistedEntity,
    batchId: string
  ): PersistedEntity {
    return this.parse(tableName, {
      ...entity,
      deletedAt: this.dependencies.now(),
      deletionBatchId: batchId,
      updatedAt: this.dependencies.now(),
      revision: entity.revision + 1,
    });
  }

  private restoreCandidate(tableName: string, entity: PersistedEntity): PersistedEntity {
    return this.parse(tableName, {
      ...entity,
      deletedAt: null,
      deletionBatchId: null,
      updatedAt: this.dependencies.now(),
      revision: entity.revision + 1,
    });
  }

  private async writeCandidates(candidates: CandidateMap): Promise<void> {
    for (const [candidateKey, candidate] of candidates) {
      const tableName = candidateKey.slice(0, candidateKey.indexOf(":"));
      await this.entityTable(tableName).put(candidate);
    }
  }

  private async createBatch(label: string, id = this.dependencies.createId()): Promise<DeletionBatch> {
    const timestamp = this.dependencies.now();
    const batch = deletionBatchSchema.parse({
      id,
      label,
      restoredAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      revision: 0,
      deletedAt: null,
      deletionBatchId: null,
    });
    await this.database.deletionBatches.add(batch);
    return batch;
  }

  private async getOrCreateBatch(id: string, label: string): Promise<DeletionBatch> {
    const existing = await this.database.deletionBatches.get(id);
    if (!existing) return this.createBatch(label, id);
    if (existing.deletedAt !== null || existing.restoredAt !== null) {
      throw new StorageIntegrityError(id, "Deletion batch cannot accept new records.");
    }
    return existing;
  }

  private async getRequired(tableName: string, id: string): Promise<PersistedEntity> {
    const entity = await this.entityTable(tableName).get(id);
    if (!entity) throw new StorageNotFoundError(id);
    return entity;
  }

  private assertRevision(entity: EntityFields, expectedRevision: number): void {
    if (entity.revision !== expectedRevision) {
      throw new StorageConflictError(entity.id, expectedRevision, entity.revision);
    }
  }

  private entityTable(tableName: string): Table<PersistedEntity, string> {
    return this.database.table(tableName) as Table<PersistedEntity, string>;
  }

  private key(tableName: string, id: string): string {
    return `${tableName}:${id}`;
  }

  private parse(tableName: string, value: unknown): PersistedEntity {
    switch (tableName) {
      case "tasks": return taskSchema.parse(value);
      case "subtasks": return subtaskSchema.parse(value);
      case "projects": return projectSchema.parse(value);
      case "lists": return taskListSchema.parse(value);
      case "categories": return categorySchema.parse(value);
      case "tags": return tagSchema.parse(value);
      case "taskTags": return taskTagSchema.parse(value);
      case "recurrenceRules": return recurrenceRuleSchema.parse(value);
      case "taskOccurrences": return taskOccurrenceSchema.parse(value);
      case "reminders": return reminderSchema.parse(value);
      case "reminderDeliveries": return reminderDeliverySchema.parse(value);
      case "preferences": return userPreferencesSchema.parse(value);
      case "activityEvents": return activityEventSchema.parse(value);
      case "migrationRecords": return migrationRecordSchema.parse(value);
      case "deletionBatches": return deletionBatchSchema.parse(value);
      case "applicationMetadata": return applicationMetadataSchema.parse(value);
      default: throw new StorageIntegrityError(tableName, "Unknown database table.");
    }
  }
}
