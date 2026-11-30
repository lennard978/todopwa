import { liveQuery, type Observable, type Table } from "dexie";
import type { ZodType } from "zod";
import type { TodoDatabase } from "./database";
import { RelationshipIntegrityManager } from "./integrity";
import {
  StorageConflictError,
  StorageError,
  StorageNotFoundError,
  toStorageError,
} from "./errors";
import type {
  ActivityEvent,
  ApplicationMetadata,
  Category,
  DeletionBatch,
  EntityCreateInput,
  EntityFields,
  EntityUpdateInput,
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

export interface RepositoryListOptions {
  includeDeleted?: boolean;
}

export interface RepositoryDependencies {
  now: () => string;
  createId: () => string;
}

export interface EntityRepository<T extends EntityFields> {
  create(input: EntityCreateInput<T>): Promise<T>;
  createPersisted(entity: T): Promise<T>;
  get(id: string): Promise<T | undefined>;
  list(options?: RepositoryListOptions): Promise<T[]>;
  update(
    id: string,
    expectedRevision: number,
    changes: EntityUpdateInput<T>
  ): Promise<T>;
  softDelete(
    id: string,
    expectedRevision: number,
    deletionBatchId?: string
  ): Promise<T>;
  restore(id: string, expectedRevision: number): Promise<T>;
  observe(options?: RepositoryListOptions): Observable<T[]>;
}

const defaultDependencies: RepositoryDependencies = {
  now: () => new Date().toISOString(),
  createId: () => crypto.randomUUID(),
};

function sortEntities<T extends EntityFields>(entities: T[]): T[] {
  return entities.sort((left, right) => {
    const leftOrder = "order" in left ? Number(left.order) : 0;
    const rightOrder = "order" in right ? Number(right.order) : 0;
    return (
      leftOrder - rightOrder ||
      left.createdAt.localeCompare(right.createdAt) ||
      left.id.localeCompare(right.id)
    );
  });
}

export class DexieEntityRepository<T extends EntityFields>
  implements EntityRepository<T>
{
  constructor(
    protected readonly database: TodoDatabase,
    protected readonly table: Table<T, string>,
    protected readonly schema: ZodType<T>,
    protected readonly dependencies: RepositoryDependencies = defaultDependencies,
    protected readonly integrity = new RelationshipIntegrityManager(
      database,
      dependencies
    )
  ) {}

  async create(input: EntityCreateInput<T>): Promise<T> {
    try {
      const timestamp = this.dependencies.now();
      const candidate = this.parse({
        ...input,
        id: this.dependencies.createId(),
        createdAt: timestamp,
        updatedAt: timestamp,
        revision: 0,
        deletedAt: null,
        deletionBatchId: null,
      });
      await this.database.transaction("rw", this.database.tables, async () => {
        await this.integrity.validate(this.table.name, candidate);
        await this.table.add(candidate);
      });
      return candidate;
    } catch (error) {
      throw toStorageError(error);
    }
  }

  async createPersisted(entity: T): Promise<T> {
    try {
      const candidate = this.parse(entity);
      await this.database.transaction("rw", this.database.tables, async () => {
        await this.integrity.validate(this.table.name, candidate);
        await this.table.add(candidate);
      });
      return candidate;
    } catch (error) {
      throw toStorageError(error);
    }
  }

  async get(id: string): Promise<T | undefined> {
    const entity = await this.table.get(id);
    return entity === undefined ? undefined : this.parse(entity);
  }

  async list(options: RepositoryListOptions = {}): Promise<T[]> {
    const entities = (await this.table.toArray()).map((entity) =>
      this.parse(entity)
    );
    const visible = options.includeDeleted
      ? entities
      : entities.filter((entity) => entity.deletedAt === null);
    return sortEntities(visible);
  }

  async update(
    id: string,
    expectedRevision: number,
    changes: EntityUpdateInput<T>
  ): Promise<T> {
    return this.writeRevision(id, expectedRevision, changes as unknown as Partial<T>);
  }

  async softDelete(
    id: string,
    expectedRevision: number,
    deletionBatchId?: string
  ): Promise<T> {
    return this.integrity.softDelete(
      this.table.name,
      id,
      expectedRevision,
      deletionBatchId
    );
  }

  async restore(id: string, expectedRevision: number): Promise<T> {
    return this.integrity.restore(this.table.name, id, expectedRevision);
  }

  observe(options: RepositoryListOptions = {}): Observable<T[]> {
    return liveQuery(() => this.list(options));
  }

  protected async writeRevision(
    id: string,
    expectedRevision: number,
    changes: Partial<T>
  ): Promise<T> {
    try {
      return await this.database.transaction("rw", this.database.tables, async () => {
        const current = await this.table.get(id);
        if (current === undefined) {
          throw new StorageNotFoundError(id);
        }
        if (current.revision !== expectedRevision) {
          throw new StorageConflictError(
            id,
            expectedRevision,
            current.revision
          );
        }

        const updated = this.parse({
          ...current,
          ...changes,
          id: current.id,
          createdAt: current.createdAt,
          updatedAt: this.dependencies.now(),
          revision: current.revision + 1,
        });
        await this.integrity.validate(this.table.name, updated);
        await this.table.put(updated);
        return updated;
      });
    } catch (error) {
      throw toStorageError(error);
    }
  }

  protected parse(value: unknown): T {
    try {
      return this.schema.parse(value);
    } catch (error) {
      throw toStorageError(error);
    }
  }
}

export interface ReorderItem {
  id: string;
  expectedRevision: number;
}

export interface TaskRepository extends EntityRepository<Task> {
  createWithSubtasks(
    task: EntityCreateInput<Task>,
    subtasks: EntityCreateInput<Subtask>[]
  ): Promise<{ task: Task; subtasks: Subtask[] }>;
  reorder(items: ReorderItem[]): Promise<Task[]>;
}

export class DexieTaskRepository
  extends DexieEntityRepository<Task>
  implements TaskRepository
{
  async createWithSubtasks(
    taskInput: EntityCreateInput<Task>,
    subtaskInputs: EntityCreateInput<Subtask>[]
  ): Promise<{ task: Task; subtasks: Subtask[] }> {
    try {
      const timestamp = this.dependencies.now();
      const task = this.parse({
        ...taskInput,
        id: this.dependencies.createId(),
        createdAt: timestamp,
        updatedAt: timestamp,
        revision: 0,
        deletedAt: null,
        deletionBatchId: null,
      });
      const subtasks = subtaskInputs.map((input) => {
        try {
          return subtaskSchema.parse({
            ...input,
            taskId: task.id,
            id: this.dependencies.createId(),
            createdAt: timestamp,
            updatedAt: timestamp,
            revision: 0,
            deletedAt: null,
            deletionBatchId: null,
          });
        } catch (error) {
          throw toStorageError(error);
        }
      });
      await this.database.transaction(
        "rw",
        this.database.tables,
        async () => {
          await this.integrity.validateTogether([
            { tableName: "tasks", entity: task },
            ...subtasks.map((entity) => ({
              tableName: "subtasks",
              entity,
            })),
          ]);
          await this.database.tasks.add(task);
          await this.database.subtasks.bulkAdd(subtasks);
        }
      );
      return { task, subtasks };
    } catch (error) {
      if (error instanceof StorageError && error.code === "validation-failed") {
        throw error;
      }
      throw new StorageError(
        "transaction-failed",
        "The task transaction failed and was rolled back.",
        toStorageError(error)
      );
    }
  }

  async reorder(items: ReorderItem[]): Promise<Task[]> {
    if (new Set(items.map(({ id }) => id)).size !== items.length) {
      throw new StorageError(
        "validation-failed",
        "A reorder request cannot contain duplicate task IDs."
      );
    }

    try {
      return await this.database.transaction(
        "rw",
        this.database.tables,
        async () => {
          const reordered: Task[] = [];
          for (const [index, item] of items.entries()) {
            const current = await this.database.tasks.get(item.id);
            if (current === undefined) {
              throw new StorageNotFoundError(item.id);
            }
            if (current.revision !== item.expectedRevision) {
              throw new StorageConflictError(
                item.id,
                item.expectedRevision,
                current.revision
              );
            }
            const updated = taskSchema.parse({
              ...current,
              order: (index + 1) * 1000,
              updatedAt: this.dependencies.now(),
              revision: current.revision + 1,
            });
            await this.integrity.validate("tasks", updated);
            await this.database.tasks.put(updated);
            reordered.push(updated);
          }
          return reordered;
        }
      );
    } catch (error) {
      throw toStorageError(error);
    }
  }
}

export interface TodoRepositories {
  tasks: TaskRepository;
  subtasks: EntityRepository<Subtask>;
  projects: EntityRepository<Project>;
  lists: ListRepository;
  categories: EntityRepository<Category>;
  tags: EntityRepository<Tag>;
  taskTags: TaskTagRepository;
  recurrenceRules: EntityRepository<RecurrenceRule>;
  taskOccurrences: EntityRepository<TaskOccurrence>;
  reminders: EntityRepository<Reminder>;
  reminderDeliveries: EntityRepository<ReminderDelivery>;
  preferences: EntityRepository<UserPreferences>;
  activityEvents: EntityRepository<ActivityEvent>;
  migrationRecords: EntityRepository<MigrationRecord>;
  deletionBatches: EntityRepository<DeletionBatch>;
  applicationMetadata: EntityRepository<ApplicationMetadata>;
}

interface ListRepository extends EntityRepository<TaskList> {
  updateWithTasks(id: string, revision: number, changes: EntityUpdateInput<TaskList>): Promise<TaskList>;
}

class DexieListRepository extends DexieEntityRepository<TaskList> implements ListRepository {
  async updateWithTasks(id: string, revision: number, changes: EntityUpdateInput<TaskList>): Promise<TaskList> {
    try {
      return await this.database.transaction("rw", this.database.tables, async () => {
        const current = await this.get(id);
        if (!current || current.deletedAt !== null) throw new StorageNotFoundError(id);
        if (current.revision !== revision) throw new StorageConflictError(id, revision, current.revision);
        const updatedAt = this.dependencies.now();
        const list = this.parse({ ...current, ...changes, updatedAt, revision: revision + 1 });
        const children = current.projectId === list.projectId ? [] :
          await this.database.tasks.where("listId").equals(id).toArray();
        const tasks = children.map((task) => taskSchema.parse({
          ...task, projectId: list.projectId, updatedAt, revision: task.revision + 1,
        }));
        await this.integrity.validateTogether([
          { tableName: "lists", entity: list }, ...tasks.map((entity) => ({ tableName: "tasks", entity })),
        ]);
        await this.database.lists.put(list);
        if (tasks.length) await this.database.tasks.bulkPut(tasks);
        return list;
      });
    } catch (error) {
      throw toStorageError(error);
    }
  }
}

interface TaskTagRepository extends EntityRepository<TaskTag> {
  reassign(id: string, expectedRevision: number): Promise<TaskTag>;
}

class DexieTaskTagRepository extends DexieEntityRepository<TaskTag> implements TaskTagRepository {
  reassign(id: string, expectedRevision: number): Promise<TaskTag> {
    // Restore only this assignment. A shared deletion batch can contain unrelated records.
    return this.writeRevision(id, expectedRevision, { deletedAt: null, deletionBatchId: null });
  }
}

export function createTodoRepositories(
  database: TodoDatabase,
  dependencies: RepositoryDependencies = defaultDependencies
): TodoRepositories {
  const integrity = new RelationshipIntegrityManager(database, dependencies);
  const repository = <T extends EntityFields>(
    table: Table<T, string>,
    schema: ZodType<T>
  ): EntityRepository<T> =>
    new DexieEntityRepository(
      database,
      table,
      schema,
      dependencies,
      integrity
    );

  return {
    tasks: new DexieTaskRepository(
      database,
      database.tasks,
      taskSchema,
      dependencies,
      integrity
    ),
    subtasks: repository(database.subtasks, subtaskSchema),
    projects: repository(database.projects, projectSchema),
    lists: new DexieListRepository(database, database.lists, taskListSchema, dependencies, integrity),
    categories: repository(database.categories, categorySchema),
    tags: repository(database.tags, tagSchema),
    taskTags: new DexieTaskTagRepository(database, database.taskTags, taskTagSchema, dependencies, integrity),
    recurrenceRules: repository(database.recurrenceRules, recurrenceRuleSchema),
    taskOccurrences: repository(database.taskOccurrences, taskOccurrenceSchema),
    reminders: repository(database.reminders, reminderSchema),
    reminderDeliveries: repository(
      database.reminderDeliveries,
      reminderDeliverySchema
    ),
    preferences: repository(database.preferences, userPreferencesSchema),
    activityEvents: repository(database.activityEvents, activityEventSchema),
    migrationRecords: repository(database.migrationRecords, migrationRecordSchema),
    deletionBatches: repository(database.deletionBatches, deletionBatchSchema),
    applicationMetadata: repository(
      database.applicationMetadata,
      applicationMetadataSchema
    ),
  };
}
