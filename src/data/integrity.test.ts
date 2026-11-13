import "fake-indexeddb/auto";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { createTodoDatabase, type TodoDatabase } from "./database";
import {
  StorageConflictError,
  StorageIntegrityError,
} from "./errors";
import type { EntityCreateInput, Task } from "./models";
import {
  createTodoRepositories,
  type RepositoryDependencies,
  type TodoRepositories,
} from "./repositories";

let sequence = 0;
let database: TodoDatabase;
let repositories: TodoRepositories;

const taskInput = (
  overrides: Partial<EntityCreateInput<Task>> = {}
): EntityCreateInput<Task> => ({
  title: "Task",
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
  let tick = 0;
  const dependencies: RepositoryDependencies = {
    createId: () => `integrity-${sequence}-${++id}`,
    now: () => new Date(Date.UTC(2026, 1, 1, 0, 0, tick++)).toISOString(),
  };
  database = createTodoDatabase({
    name: `todopwa-integrity-${sequence}`,
    indexedDB,
    IDBKeyRange,
  });
  repositories = createTodoRepositories(database, dependencies);
});

afterEach(async () => {
  database.close();
  await database.delete();
});

async function createProjectHierarchy() {
  const project = await repositories.projects.create({
    name: "Project",
    description: null,
    color: null,
    archivedAt: null,
    order: 1000,
  });
  const list = await repositories.lists.create({
    projectId: project.id,
    name: "List",
    color: null,
    order: 1000,
  });
  const category = await repositories.categories.create({
    name: "Category",
    color: null,
    order: 1000,
  });
  const task = await repositories.tasks.create(
    taskInput({
      projectId: project.id,
      listId: list.id,
      categoryId: category.id,
    })
  );
  return { project, list, category, task };
}

async function createRecurringTask() {
  const task = await repositories.tasks.create(taskInput());
  const rule = await repositories.recurrenceRules.create({
    taskId: task.id,
    frequency: "daily",
    interval: 1,
    daysOfWeek: [],
    monthDay: null,
    endsAt: null,
    occurrenceCount: null,
  });
  const occurrence = await repositories.taskOccurrences.create({
    taskId: task.id,
    recurrenceRuleId: rule.id,
    scheduledFor: "2026-02-02T00:00:00.000Z",
    completedAt: null,
    skippedAt: null,
  });
  const reminder = await repositories.reminders.create({
    taskId: task.id,
    occurrenceId: occurrence.id,
    remindAt: "2026-02-01T23:00:00.000Z",
    status: "pending",
  });
  const delivery = await repositories.reminderDeliveries.create({
    reminderId: reminder.id,
    channel: "browser-notification",
    attemptedAt: "2026-02-01T23:00:00.000Z",
    deliveredAt: null,
    errorCode: null,
  });
  return { task, rule, occurrence, reminder, delivery };
}

describe("repository relationship integrity", () => {
  it("creates a valid project, list, category, task, and subtask hierarchy", async () => {
    const { task } = await createProjectHierarchy();
    const subtask = await repositories.subtasks.create({
      taskId: task.id,
      title: "Child",
      checked: false,
      order: 1000,
    });
    expect(subtask.taskId).toBe(task.id);
  });

  it("rejects missing and soft-deleted parents", async () => {
    await expect(
      repositories.subtasks.create({
        taskId: "missing",
        title: "Orphan",
        checked: false,
        order: 1000,
      })
    ).rejects.toBeInstanceOf(StorageIntegrityError);

    const task = await repositories.tasks.create(taskInput());
    await repositories.tasks.softDelete(task.id, task.revision);
    await expect(
      repositories.subtasks.create({
        taskId: task.id,
        title: "Orphan",
        checked: false,
        order: 1000,
      })
    ).rejects.toBeInstanceOf(StorageIntegrityError);
  });

  it("rejects task list, project, and category ownership mismatches", async () => {
    const first = await createProjectHierarchy();
    const otherProject = await repositories.projects.create({
      name: "Other",
      description: null,
      color: null,
      archivedAt: null,
      order: 2000,
    });
    await expect(
      repositories.tasks.create(
        taskInput({ projectId: otherProject.id, listId: first.list.id })
      )
    ).rejects.toBeInstanceOf(StorageIntegrityError);
    await expect(
      repositories.tasks.create(taskInput({ categoryId: "missing" }))
    ).rejects.toBeInstanceOf(StorageIntegrityError);
  });

  it("rejects invalid task-tag links", async () => {
    const task = await repositories.tasks.create(taskInput());
    const tag = await repositories.tags.create({
      name: "Tag",
      normalizedName: "tag",
      color: null,
    });
    await expect(
      repositories.taskTags.create({ taskId: "missing", tagId: tag.id })
    ).rejects.toBeInstanceOf(StorageIntegrityError);
    await expect(
      repositories.taskTags.create({ taskId: task.id, tagId: "missing" })
    ).rejects.toBeInstanceOf(StorageIntegrityError);
  });

  it("rejects recurrence and occurrence ownership mismatches", async () => {
    const first = await createRecurringTask();
    const secondTask = await repositories.tasks.create(taskInput({ order: 2000 }));
    await expect(
      repositories.taskOccurrences.create({
        taskId: secondTask.id,
        recurrenceRuleId: first.rule.id,
        scheduledFor: "2026-02-03T00:00:00.000Z",
        completedAt: null,
        skippedAt: null,
      })
    ).rejects.toBeInstanceOf(StorageIntegrityError);
  });

  it("rejects inconsistent reminders and delivery chains", async () => {
    const recurring = await createRecurringTask();
    const secondTask = await repositories.tasks.create(taskInput({ order: 2000 }));
    await expect(
      repositories.reminders.create({
        taskId: secondTask.id,
        occurrenceId: recurring.occurrence.id,
        remindAt: "2026-02-01T23:00:00.000Z",
        status: "pending",
      })
    ).rejects.toBeInstanceOf(StorageIntegrityError);
    await expect(
      repositories.reminderDeliveries.create({
        reminderId: "missing",
        channel: "browser-notification",
        attemptedAt: "2026-02-01T23:00:00.000Z",
        deliveredAt: null,
        errorCode: null,
      })
    ).rejects.toBeInstanceOf(StorageIntegrityError);
  });

  it("rolls back updates that would break a relationship", async () => {
    const { task } = await createProjectHierarchy();
    await expect(
      repositories.tasks.update(task.id, task.revision, {
        categoryId: "missing",
      })
    ).rejects.toBeInstanceOf(StorageIntegrityError);
    expect((await repositories.tasks.get(task.id))?.categoryId).toBe(task.categoryId);
  });

  it("serializes concurrent parent deletion and child creation", async () => {
    const task = await repositories.tasks.create(taskInput());
    const results = await Promise.allSettled([
      repositories.tasks.softDelete(task.id, task.revision),
      repositories.subtasks.create({
        taskId: task.id,
        title: "Concurrent child",
        checked: false,
        order: 1000,
      }),
    ]);
    expect(results.some(({ status }) => status === "fulfilled")).toBe(true);
    expect(await repositories.subtasks.list()).toEqual([]);
  });

  it("cascades task deletion and restores the grouped hierarchy", async () => {
    const recurring = await createRecurringTask();
    const subtask = await repositories.subtasks.create({
      taskId: recurring.task.id,
      title: "Child",
      checked: false,
      order: 1000,
    });
    const tag = await repositories.tags.create({
      name: "Tag",
      normalizedName: "tag",
      color: null,
    });
    const link = await repositories.taskTags.create({
      taskId: recurring.task.id,
      tagId: tag.id,
    });

    const deleted = await repositories.tasks.softDelete(
      recurring.task.id,
      recurring.task.revision
    );
    expect(await repositories.subtasks.list()).toEqual([]);
    expect(await repositories.taskTags.list()).toEqual([]);
    expect(await repositories.recurrenceRules.list()).toEqual([]);
    expect(await repositories.taskOccurrences.list()).toEqual([]);
    expect(await repositories.reminders.list()).toEqual([]);
    expect(await repositories.reminderDeliveries.list()).toEqual([]);
    const deletedSubtask = await repositories.subtasks.get(subtask.id);
    expect(deletedSubtask?.deletionBatchId).toBe(deleted.deletionBatchId);

    await repositories.tasks.restore(deleted.id, deleted.revision);
    expect(await repositories.subtasks.get(subtask.id)).toMatchObject({ deletedAt: null });
    expect(await repositories.taskTags.get(link.id)).toMatchObject({ deletedAt: null });
    expect(await repositories.reminderDeliveries.get(recurring.delivery.id)).toMatchObject({ deletedAt: null });
    expect(
      (await repositories.deletionBatches.get(deleted.deletionBatchId ?? ""))
        ?.restoredAt
    ).not.toBeNull();
  });

  it("cascades project and list deletion without affecting Inbox tasks", async () => {
    const hierarchy = await createProjectHierarchy();
    const inbox = await repositories.tasks.create(taskInput({ title: "Inbox" }));
    await repositories.projects.softDelete(
      hierarchy.project.id,
      hierarchy.project.revision
    );
    expect(await repositories.lists.list()).toEqual([]);
    expect((await repositories.tasks.list()).map(({ id }) => id)).toEqual([
      inbox.id,
    ]);
  });

  it("cascades direct list deletion to its tasks", async () => {
    const hierarchy = await createProjectHierarchy();
    await repositories.lists.softDelete(
      hierarchy.list.id,
      hierarchy.list.revision
    );
    expect(await repositories.tasks.list()).toEqual([]);
    expect(await repositories.projects.list()).toHaveLength(1);
  });

  it("nulls category references and soft-deletes tag links", async () => {
    const hierarchy = await createProjectHierarchy();
    const tag = await repositories.tags.create({
      name: "Tag",
      normalizedName: "tag",
      color: null,
    });
    await repositories.taskTags.create({ taskId: hierarchy.task.id, tagId: tag.id });
    await repositories.categories.softDelete(
      hierarchy.category.id,
      hierarchy.category.revision
    );
    expect((await repositories.tasks.get(hierarchy.task.id))?.categoryId).toBeNull();
    await repositories.tags.softDelete(tag.id, tag.revision);
    expect(await repositories.taskTags.list()).toEqual([]);
  });

  it("rejects restoration when an external parent remains deleted", async () => {
    const hierarchy = await createProjectHierarchy();
    const deletedList = await repositories.lists.softDelete(
      hierarchy.list.id,
      hierarchy.list.revision
    );
    await repositories.projects.softDelete(
      hierarchy.project.id,
      hierarchy.project.revision
    );
    await expect(
      repositories.lists.restore(deletedList.id, deletedList.revision)
    ).rejects.toBeInstanceOf(StorageIntegrityError);
  });

  it("rejects relationship updates to soft-deleted parents", async () => {
    const hierarchy = await createProjectHierarchy();
    const inboxTask = await repositories.tasks.create(
      taskInput({ title: "Inbox", order: 2000 })
    );
    await repositories.lists.softDelete(
      hierarchy.list.id,
      hierarchy.list.revision
    );
    await expect(
      repositories.tasks.update(inboxTask.id, inboxTask.revision, {
        projectId: hierarchy.project.id,
        listId: hierarchy.list.id,
      })
    ).rejects.toBeInstanceOf(StorageIntegrityError);
  });

  it("enforces unique task-tag and recurrence relationships", async () => {
    const task = await repositories.tasks.create(taskInput());
    const tag = await repositories.tags.create({
      name: "Unique",
      normalizedName: "unique",
      color: null,
    });
    await repositories.taskTags.create({ taskId: task.id, tagId: tag.id });
    await expect(
      repositories.taskTags.create({ taskId: task.id, tagId: tag.id })
    ).rejects.toMatchObject({ code: "constraint" });

    const ruleInput = {
      taskId: task.id,
      frequency: "daily" as const,
      interval: 1,
      daysOfWeek: [],
      monthDay: null,
      endsAt: null,
      occurrenceCount: null,
    };
    await repositories.recurrenceRules.create(ruleInput);
    await expect(
      repositories.recurrenceRules.create(ruleInput)
    ).rejects.toMatchObject({ code: "constraint" });
  });

  it("keeps deterministic ordering within Inbox and individual lists", async () => {
    const hierarchy = await createProjectHierarchy();
    await repositories.tasks.create(
      taskInput({ title: "Inbox second", order: 2000 })
    );
    await repositories.tasks.create(
      taskInput({ title: "Inbox first", order: 1000 })
    );
    await repositories.tasks.create(
      taskInput({
        title: "List second",
        projectId: hierarchy.project.id,
        listId: hierarchy.list.id,
        order: 3000,
      })
    );
    await repositories.tasks.create(
      taskInput({
        title: "List first",
        projectId: hierarchy.project.id,
        listId: hierarchy.list.id,
        order: 2000,
      })
    );
    const tasks = await repositories.tasks.list();
    expect(
      tasks.filter(({ listId }) => listId === null).map(({ title }) => title)
    ).toEqual(["Inbox first", "Inbox second"]);
    expect(
      tasks
        .filter(({ listId }) => listId === hierarchy.list.id)
        .map(({ title }) => title)
    ).toEqual(["Task", "List first", "List second"]);
  });

  it("rolls back earlier reorder writes after a late revision conflict", async () => {
    const first = await repositories.tasks.create(
      taskInput({ title: "First", order: 1000 })
    );
    const second = await repositories.tasks.create(
      taskInput({ title: "Second", order: 2000 })
    );
    await repositories.tasks.update(second.id, second.revision, {
      title: "Newer second",
    });
    await expect(
      repositories.tasks.reorder([
        { id: first.id, expectedRevision: first.revision },
        { id: second.id, expectedRevision: second.revision },
      ])
    ).rejects.toBeInstanceOf(StorageConflictError);
    expect(await repositories.tasks.get(first.id)).toMatchObject({
      order: 1000,
      revision: 0,
    });
  });

  it("remains consistent across repeated delete and restore cycles", async () => {
    const task = await repositories.tasks.create(taskInput());
    const subtask = await repositories.subtasks.create({
      taskId: task.id,
      title: "Child",
      checked: false,
      order: 1000,
    });
    const firstDelete = await repositories.tasks.softDelete(
      task.id,
      task.revision
    );
    const firstRestore = await repositories.tasks.restore(
      task.id,
      firstDelete.revision
    );
    const secondDelete = await repositories.tasks.softDelete(
      task.id,
      firstRestore.revision
    );
    await repositories.tasks.restore(task.id, secondDelete.revision);
    expect(await repositories.tasks.get(task.id)).toMatchObject({
      deletedAt: null,
      revision: 4,
    });
    expect(await repositories.subtasks.get(subtask.id)).toMatchObject({
      deletedAt: null,
      revision: 4,
    });
  });

  it("preserves revision conflicts on relationship-bearing records", async () => {
    const hierarchy = await createProjectHierarchy();
    const updated = await repositories.tasks.update(
      hierarchy.task.id,
      hierarchy.task.revision,
      { title: "Updated" }
    );
    await expect(
      repositories.tasks.update(hierarchy.task.id, hierarchy.task.revision, {
        title: "Stale",
      })
    ).rejects.toBeInstanceOf(StorageConflictError);
    expect(updated.revision).toBe(1);
  });

  it("does not leave active orphans after direct recurrence deletion", async () => {
    const recurring = await createRecurringTask();
    await repositories.recurrenceRules.softDelete(
      recurring.rule.id,
      recurring.rule.revision
    );
    expect(await repositories.taskOccurrences.list()).toEqual([]);
    expect(await repositories.reminders.list()).toEqual([]);
    expect(await repositories.reminderDeliveries.list()).toEqual([]);
  });

  it("cascades activity events with their referenced entity", async () => {
    const task = await repositories.tasks.create(taskInput());
    await repositories.activityEvents.create({
      entityType: "task",
      entityId: task.id,
      action: "created",
      payload: {},
    });
    await repositories.tasks.softDelete(task.id, task.revision);
    expect(await repositories.activityEvents.list()).toEqual([]);
  });
});
