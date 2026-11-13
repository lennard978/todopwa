import Dexie, { type Table } from "dexie";
import type {
  ActivityEvent,
  ApplicationMetadata,
  Category,
  DeletionBatch,
  MigrationRecord,
  Project,
  RecurrenceRule,
  Reminder,
  ReminderDelivery,
  Subtask,
  Tag,
  Task,
  TaskList,
  TaskOccurrence,
  TaskTag,
  UserPreferences,
} from "./models";
import { StorageOpenError } from "./errors";

export const TODO_DATABASE_NAME = "todopwa-foundation";
export const TODO_DATABASE_VERSION = 1;

export const TODO_DATABASE_SCHEMA = Object.freeze({
  tasks:
    "id, order, status, projectId, listId, categoryId, dueAt, updatedAt, revision, deletedAt, deletionBatchId",
  subtasks:
    "id, taskId, [taskId+order], order, checked, updatedAt, revision, deletedAt, deletionBatchId",
  projects:
    "id, order, name, archivedAt, updatedAt, revision, deletedAt, deletionBatchId",
  lists:
    "id, projectId, [projectId+order], order, name, updatedAt, revision, deletedAt, deletionBatchId",
  categories:
    "id, order, name, updatedAt, revision, deletedAt, deletionBatchId",
  tags: "id, &normalizedName, name, updatedAt, revision, deletedAt, deletionBatchId",
  taskTags:
    "id, &[taskId+tagId], taskId, tagId, updatedAt, revision, deletedAt, deletionBatchId",
  recurrenceRules:
    "id, &taskId, frequency, endsAt, updatedAt, revision, deletedAt, deletionBatchId",
  taskOccurrences:
    "id, taskId, recurrenceRuleId, [taskId+scheduledFor], scheduledFor, updatedAt, revision, deletedAt, deletionBatchId",
  reminders:
    "id, taskId, occurrenceId, remindAt, status, updatedAt, revision, deletedAt, deletionBatchId",
  reminderDeliveries:
    "id, reminderId, [reminderId+attemptedAt], attemptedAt, deliveredAt, updatedAt, revision, deletedAt, deletionBatchId",
  preferences: "id, updatedAt, revision, deletedAt, deletionBatchId",
  activityEvents:
    "id, [entityType+entityId], entityType, entityId, action, createdAt, deletedAt, deletionBatchId",
  migrationRecords:
    "id, &migrationKey, status, completedAt, updatedAt, revision, deletedAt, deletionBatchId",
  deletionBatches:
    "id, createdAt, restoredAt, updatedAt, revision, deletedAt, deletionBatchId",
  applicationMetadata:
    "id, &key, updatedAt, revision, deletedAt, deletionBatchId",
} as const);

export interface TodoDatabaseOptions {
  name?: string;
  indexedDB?: IDBFactory;
  IDBKeyRange?: typeof IDBKeyRange;
}

export class TodoDatabase extends Dexie {
  tasks!: Table<Task, string>;
  subtasks!: Table<Subtask, string>;
  projects!: Table<Project, string>;
  lists!: Table<TaskList, string>;
  categories!: Table<Category, string>;
  tags!: Table<Tag, string>;
  taskTags!: Table<TaskTag, string>;
  recurrenceRules!: Table<RecurrenceRule, string>;
  taskOccurrences!: Table<TaskOccurrence, string>;
  reminders!: Table<Reminder, string>;
  reminderDeliveries!: Table<ReminderDelivery, string>;
  preferences!: Table<UserPreferences, string>;
  activityEvents!: Table<ActivityEvent, string>;
  migrationRecords!: Table<MigrationRecord, string>;
  deletionBatches!: Table<DeletionBatch, string>;
  applicationMetadata!: Table<ApplicationMetadata, string>;

  constructor(options: TodoDatabaseOptions = {}) {
    const dependencies =
      options.indexedDB && options.IDBKeyRange
        ? {
            indexedDB: options.indexedDB,
            IDBKeyRange: options.IDBKeyRange,
          }
        : undefined;

    super(options.name ?? TODO_DATABASE_NAME, dependencies);
    this.version(TODO_DATABASE_VERSION).stores(TODO_DATABASE_SCHEMA);
  }
}

export function createTodoDatabase(
  options: TodoDatabaseOptions = {}
): TodoDatabase {
  return new TodoDatabase(options);
}

export async function openTodoDatabase(database: TodoDatabase): Promise<void> {
  try {
    await database.open();
  } catch (error) {
    throw new StorageOpenError(error);
  }
}
