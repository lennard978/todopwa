import { liveQuery, type Subscription } from "dexie";
import { StorageConflictError, StorageError, StorageNotFoundError, toStorageError } from "../data/errors";
import type { RecurrenceRule, Subtask, Task, TaskList } from "../data/models";
import type { TodoRepositories } from "../data/repositories";
import type { TodoDatabase } from "../data/database";
import { readWorkspaceGeneration } from "../data/workspace-generation";
import { detailsError, emptyDetails, linkVersions, localCalendarDate, normalizeTagName, type TagSnapshot, type TaskDetails } from "../task-details";
import { validateTaskTitle } from "../task-title";
import { moveItem } from "../task-organization";
import { inTaskScope, type Assignment, type TaskScope, type WorkspaceAction, type WorkspaceRecord, type Workspaces } from "../workspaces";
import { SchedulingRepository } from "../data/scheduling-repository";
import { DISABLED_SCHEDULE } from "../scheduling";

function assertOrder(current: Array<Task | Subtask>, expected: Array<Task | Subtask>): void {
  if (current.length !== expected.length || current.some((item, index) =>
    item.id !== expected[index]?.id || item.revision !== expected[index]?.revision)) {
    throw new StorageError("conflict", "The list changed in another tab.");
  }
}

function canSwapOrder(items: Array<Task | Subtask>, firstOrder: number, secondOrder: number): boolean {
  return firstOrder !== secondOrder && items.filter(({ order }) => order === firstOrder || order === secondOrder).length === 2;
}


export type TaskListener = (tasks: Task[]) => void;
export type ErrorListener = (error: StorageError) => void;

export class IndexedDbTaskAdapter {
  readonly scheduling: SchedulingRepository;
  constructor(
    private readonly database: TodoDatabase,
    private readonly repositories: TodoRepositories,
    private readonly now: () => string = () => new Date().toISOString()
  ) {
    this.scheduling = new SchedulingRepository(database, repositories, now);
  }

  list(): Promise<Task[]> {
    return this.repositories.tasks.list();
  }

  create(title: string, assignment?: Assignment, dueDate?: string): Promise<Task> {
    return this.createDetailed(title, dueDate ? { ...emptyDetails, dueDate } : emptyDetails, assignment);
  }

  async createDetailed(title: string, details: TaskDetails, assignment: Assignment = { listId: null, categoryId: null }): Promise<Task> {
    const trimmed = title.trim();
    if (!trimmed) {
      throw new StorageError("validation-failed", "A task title is required.");
    }
    return this.atomicDetails(details, async () => {
      const projectId = await this.destinationProject(assignment.listId);
      const task = await this.repositories.tasks.create({
        ...this.detailFields(trimmed, details),
        status: "active",
        projectId,
        ...assignment,
        completedAt: null,
        order: await this.frontOrder(assignment.listId),
      });
      await this.syncTags(task.id, details);
      return task;
    });
  }

  async saveDetails(id: string, revision: number, expectedLinks: string, title: string, details: TaskDetails, assignment?: Assignment): Promise<Task> {
    return this.atomicDetails(details, async () => {
      const current = await this.repositories.tasks.get(id);
      if (!current || current.deletedAt !== null) throw new StorageNotFoundError(id);
      if (current.revision !== revision) throw new StorageConflictError(id, revision, current.revision);
      if (!details.dueDate && current.dueAt) {
        const rule = await this.database.recurrenceRules.where("taskId").equals(id).first();
        if (rule && !rule.deletedAt && rule.endsAt !== DISABLED_SCHEDULE) {
          throw new StorageError("validation-failed", "Disable repetition before removing the start date.");
        }
      }
      const links = await this.database.taskTags.where("taskId").equals(id).toArray();
      if (linkVersions(links, id) !== expectedLinks) throw new StorageError("conflict", "Task tags changed in another tab.");
      const changes = this.detailFields(title.trim(), details, current.dueAt);
      const moving = assignment && assignment.listId !== current.listId;
      const task = await this.repositories.tasks.update(id, revision, {
        ...changes, ...(assignment ? { categoryId: assignment.categoryId } : {}),
        ...(moving ? { listId: assignment.listId, projectId: await this.destinationProject(assignment.listId),
          order: await this.frontOrder(assignment.listId) } : {}),
      });
      await this.syncTags(id, details);
      return task;
    });
  }

  private async destinationProject(listId: string | null): Promise<string | null> {
    if (listId === null) return null;
    const list = await this.repositories.lists.get(listId);
    if (!list || list.deletedAt !== null) throw new StorageError("validation-failed", "That list is no longer available.");
    await this.checkProject(list.projectId);
    return list.projectId;
  }

  private async checkProject(id: string | null): Promise<void> {
    if (id === null) return;
    const project = await this.repositories.projects.get(id);
    if (!project || project.deletedAt !== null || project.archivedAt !== null) {
      throw new StorageError("validation-failed", "That project is unavailable or archived.");
    }
  }

  private async frontOrder(listId: string | null): Promise<number> {
    let existing = (await this.list()).filter((task) => task.listId === listId);
    if ((existing[0]?.order ?? 1000) <= 0) existing = await this.reorder(existing);
    return (existing[0]?.order ?? 1000) / 2;
  }

  async workspace(action: WorkspaceAction): Promise<void> {
    try {
      await this.database.transaction("rw", this.database.tables, async () => {
        const repos = this.repositories;
        if (action.type === "archive") {
          const current = await repos.projects.get(action.project.id);
          if (!current || current.deletedAt !== null) throw new StorageNotFoundError(action.project.id);
          await repos.projects.update(current.id, action.project.revision, { archivedAt: current.archivedAt ? null : this.now() });
          return;
        }
        if (action.type === "move") { await this.moveContainer(action); return; }
        if (action.type === "delete") { await this.removeContainer(action.kind, action.record); return; }
        const { kind, record, fields } = action;
        const basic = { name: fields.name.trim(), color: fields.color || null };
        if (record) {
          const current = await (kind === "project" ? repos.projects : kind === "list" ? repos.lists : repos.categories).get(record.id);
          if (!current || current.deletedAt !== null) throw new StorageNotFoundError(record.id);
          if (kind === "project") await repos.projects.update(record.id, record.revision, { ...basic, description: fields.description || null });
          else if (kind === "category") await repos.categories.update(record.id, record.revision, basic);
          else {
            const changed = (current as TaskList).projectId !== fields.projectId;
            await this.checkProject(fields.projectId);
            await repos.lists.updateWithTasks(record.id, record.revision, { ...basic, projectId: fields.projectId,
              ...(changed ? { order: await this.nextListOrder(fields.projectId) } : {}) });
          }
        } else if (kind === "project") {
          await repos.projects.create({ ...basic, description: fields.description || null, archivedAt: null,
            order: ((await repos.projects.list()).at(-1)?.order ?? 0) + 1000 });
        } else if (kind === "category") {
          await repos.categories.create({ ...basic, order: ((await repos.categories.list()).at(-1)?.order ?? 0) + 1000 });
        } else {
          await this.checkProject(fields.projectId);
          await repos.lists.create({ ...basic, projectId: fields.projectId, order: await this.nextListOrder(fields.projectId) });
        }
      });
    } catch (error) { throw toStorageError(error); }
  }

  private async nextListOrder(projectId: string | null): Promise<number> {
    return ((await this.repositories.lists.list()).filter((list) => list.projectId === projectId).at(-1)?.order ?? 0) + 1000;
  }

  private async removeContainer(kind: "project" | "list" | "category", record: WorkspaceRecord): Promise<void> {
    const { projects, lists, categories, tasks } = this.repositories;
    if (kind === "category") { await categories.softDelete(record.id, record.revision); return; }
    const current = await (kind === "list" ? lists : projects).get(record.id);
    if (!current || current.deletedAt !== null) throw new StorageNotFoundError(record.id);
    if (current.revision !== record.revision) throw new StorageConflictError(record.id, record.revision, current.revision);
    if (kind === "project") {
      const children = (await lists.list()).filter((list) => list.projectId === record.id);
      let nextOrder = await this.nextListOrder(null);
      for (const list of children) {
        await lists.updateWithTasks(list.id, list.revision, { projectId: null, order: nextOrder });
        nextOrder += 1000;
      }
      for (const task of await this.database.tasks.where("projectId").equals(record.id).toArray()) {
        await tasks.update(task.id, task.revision, { projectId: null, listId: null });
      }
      await projects.softDelete(record.id, record.revision);
    } else {
      let order = ((await this.list()).filter((task) => task.listId === null).at(-1)?.order ?? 0) + 1000;
      const members = (await this.database.tasks.where("listId").equals(record.id).toArray())
        .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      for (const task of members) {
        await tasks.update(task.id, task.revision, { projectId: null, listId: null, order });
        order += 1000;
      }
      await lists.softDelete(record.id, record.revision);
    }
  }

  private async moveContainer(action: Extract<WorkspaceAction, { type: "move" }>): Promise<void> {
    const repo = action.kind === "project" ? this.repositories.projects : this.repositories.lists;
    const reference = action.siblings[0];
    if (action.kind === "list") await this.checkProject((reference as TaskList | undefined)?.projectId ?? null);
    const current = (await repo.list()).filter((value) => "archivedAt" in value
      ? value.archivedAt === null : value.projectId === (reference as TaskList | undefined)?.projectId);
    if (current.length !== action.siblings.length ||
      current.some((item, i) => item.id !== action.siblings[i]?.id || item.revision !== action.siblings[i]?.revision)) {
      throw new StorageError("conflict", "Workspace order changed in another tab.");
    }
    for (const [index, item] of moveItem(current, action.index, action.direction).entries()) {
      const order = (index + 1) * 1000;
      if (order !== item.order) await repo.update(item.id, item.revision, { order });
    }
  }

  private async workspaceSnapshot(): Promise<Workspaces> {
    const [projects, lists, categories] = await Promise.all([
      this.repositories.projects.list(), this.repositories.lists.list(), this.repositories.categories.list(),
    ]);
    return { projects, lists, categories };
  }

  private detailFields(title: string, details: TaskDetails, previousDue: string | null = null) {
    // UTC midnight encodes a calendar date, not a scheduled instant. Keep existing times if the date is untouched.
    const dueAt = !details.dueDate ? null :
      previousDue?.slice(0, 10) === details.dueDate ? previousDue : `${details.dueDate}T00:00:00.000Z`;
    return { title, notes: details.notes || null, priority: details.priority, dueAt };
  }

  private async atomicDetails(details: TaskDetails, operation: () => Promise<Task>): Promise<Task> {
    const validation = detailsError(details);
    if (validation) throw new StorageError("validation-failed", validation);
    try {
      return await this.database.transaction("rw", this.database.tables, operation);
    } catch (error) {
      throw toStorageError(error);
    }
  }

  private async syncTags(taskId: string, details: TaskDetails): Promise<void> {
    const links = await this.database.taskTags.where("taskId").equals(taskId).toArray();
    const selected = new Set<string>();
    for (const choice of details.tags) {
      const normalizedName = normalizeTagName(choice.name);
      let tag = choice.id === null
        ? await this.database.tags.where("normalizedName").equals(normalizedName).first()
        : await this.repositories.tags.get(choice.id);
      if ((choice.id !== null && !tag) || (tag && tag.deletedAt !== null)) {
        throw new StorageError("validation-failed", `Tag “${choice.name}” is no longer available. Remove it or choose another name.`);
      }
      tag ??= await this.repositories.tags.create({ name: choice.name.trim().normalize("NFC"), normalizedName, color: null });
      selected.add(tag.id);
    }
    for (const link of links) {
      if (link.deletedAt === null && !selected.has(link.tagId)) await this.repositories.taskTags.softDelete(link.id, link.revision);
    }
    for (const tagId of selected) {
      const link = links.find((item) => item.tagId === tagId);
      if (!link) await this.repositories.taskTags.create({ taskId, tagId });
      else if (link.deletedAt !== null) await this.repositories.taskTags.reassign(link.id, link.revision);
    }
  }

  private async tagSnapshot(): Promise<TagSnapshot> {
    const [tags, links] = await Promise.all([this.repositories.tags.list(), this.repositories.taskTags.list()]);
    return { tags, links };
  }

  readDetails(id: string): Promise<{ task: Task; snapshot: TagSnapshot } | undefined> {
    return this.database.transaction("r", [this.database.tasks, this.database.tags, this.database.taskTags], async () => {
      const task = await this.repositories.tasks.get(id);
      return task && task.deletedAt === null ? { task, snapshot: await this.tagSnapshot() } : undefined;
    });
  }

  async toggle(task: Task): Promise<Task> {
    const completed = task.status !== "completed";
    return this.repositories.tasks.update(task.id, task.revision, {
      status: completed ? "completed" : "active",
      completedAt: completed ? this.now() : null,
    });
  }

  rename(id: string, revision: number, title: string): Promise<Task> {
    return this.repositories.tasks.update(id, revision, { title });
  }

  delete(task: Task, expectedSchedule?: Pick<RecurrenceRule, "id" | "revision">): Promise<Task> {
    return this.database.transaction("rw", this.database.tables, async () => {
      const rule = await this.database.recurrenceRules.where("taskId").equals(task.id).first();
      const active = rule && !rule.deletedAt ? rule : undefined;
      if (active?.id !== expectedSchedule?.id || active?.revision !== expectedSchedule?.revision) {
        throw new StorageError("conflict", "This task has a saved schedule. Review it before deleting.");
      }
      return this.repositories.tasks.softDelete(task.id, task.revision);
    });
  }

  async clear(tasks: Task[], scope?: TaskScope): Promise<void> {
    await this.database.transaction("rw", this.database.tables, async () => {
      if (scope) {
        const archived = scope.kind === "smart" ? new Set((await this.repositories.projects.list())
          .filter(({ archivedAt }) => !!archivedAt).map(({ id }) => id)) : undefined;
        if (scope.kind === "smart" && scope.view.day !== localCalendarDate(new Date())) {
          throw new StorageError("conflict", "The local day changed. Review the current list before clearing.");
        }
        assertOrder((await this.list()).filter((task) => inTaskScope(task, scope, archived)), tasks);
      }
      if (tasks.length && (await this.database.recurrenceRules.where("taskId").anyOf(tasks.map(({ id }) => id))
        .filter((rule) => rule.deletedAt === null).count())) {
        throw new StorageError("conflict", "The list includes a saved series. Delete series individually after review.");
      }
      for (const task of tasks) {
        await this.repositories.tasks.softDelete(task.id, task.revision);
      }
    });
  }

  reorder(tasks: Task[]): Promise<Task[]> {
    return this.repositories.tasks.reorder(
      tasks.map(({ id, revision }) => ({ id, expectedRevision: revision }))
    );
  }

  async moveTask(expected: Task[], index: number, direction: -1 | 1, scope?: TaskScope): Promise<void> {
    try {
      await this.database.transaction("rw", this.database.tables, async () => {
        const current = (await this.list()).filter((task) => inTaskScope(task, scope));
        assertOrder(current, expected);
        const from = current[index], to = current[index + direction];
        if (!from || !to) return;
        if (canSwapOrder(current, from.order, to.order)) {
          await this.repositories.tasks.update(from.id, from.revision, { order: to.order });
          await this.repositories.tasks.update(to.id, to.revision, { order: from.order });
        } else await this.reorder(moveItem(current, index, direction));
      });
    } catch (error) {
      throw toStorageError(error);
    }
  }

  private async activeParent(id: string): Promise<void> {
    const task = await this.repositories.tasks.get(id);
    if (!task || task.deletedAt !== null) throw new StorageNotFoundError(id);
  }

  addSubtask(taskId: string, title: string): Promise<Subtask> {
    const validation = validateTaskTitle(title);
    if (validation) return Promise.reject(new StorageError("validation-failed", validation));
    return this.database.transaction("rw", this.database.tables, async () => {
      await this.activeParent(taskId);
      const siblings = await this.database.subtasks.where("taskId").equals(taskId).toArray();
      const order = siblings.reduce((max, sibling) => Math.max(max, sibling.order), 0) + 1000;
      return this.repositories.subtasks.create({ taskId, title: title.trim(), checked: false, order });
    });
  }

  updateSubtask(item: Subtask, changes: { title: string } | { checked: boolean }): Promise<Subtask> {
    if ("title" in changes) {
      const validation = validateTaskTitle(changes.title);
      if (validation) return Promise.reject(new StorageError("validation-failed", validation));
      changes = { title: changes.title.trim() };
    }
    return this.database.transaction("rw", this.database.tables, async () => {
      await this.activeParent(item.taskId);
      return this.repositories.subtasks.update(item.id, item.revision, changes);
    });
  }

  deleteSubtask(item: Subtask): Promise<Subtask> {
    return this.repositories.subtasks.softDelete(item.id, item.revision);
  }

  moveSubtask(taskId: string, expected: Subtask[], index: number, direction: -1 | 1): Promise<void> {
    return this.database.transaction("rw", this.database.tables, async () => {
      await this.activeParent(taskId);
      const current = (await this.repositories.subtasks.list()).filter((item) => item.taskId === taskId);
      assertOrder(current, expected);
      const from = current[index], to = current[index + direction];
      if (!from || !to) return;
      if (canSwapOrder(current, from.order, to.order)) {
        await this.repositories.subtasks.update(from.id, from.revision, { order: to.order });
        await this.repositories.subtasks.update(to.id, to.revision, { order: from.order });
        return;
      }
      for (const [position, item] of moveItem(current, index, direction).entries()) {
        const order = (position + 1) * 1000;
        if (item.order !== order) await this.repositories.subtasks.update(item.id, item.revision, { order });
      }
    });
  }

  async workspaceEpoch(): Promise<string> { return (await readWorkspaceGeneration(this.database)).epoch; }

  observe(onTasks: TaskListener, onError: ErrorListener, onTags?: (snapshot: TagSnapshot) => void,
    onSubtasks?: (subtasks: Subtask[]) => void, onWorkspaces?: (value: Workspaces) => void,
    onEpoch?: (epoch: string) => void): () => void {
    const subscription: Subscription = onTags
      ? liveQuery(() => this.database.transaction("r", [this.database.tasks, this.database.tags, this.database.taskTags, this.database.subtasks,
        this.database.projects, this.database.lists, this.database.categories, this.database.applicationMetadata],
        async () => {
          const [tasks, snapshot, subtasks, workspaces, epoch] = await Promise.all([
            this.list(), this.tagSnapshot(), onSubtasks ? this.repositories.subtasks.list() : [],
            onWorkspaces ? this.workspaceSnapshot() : null, onEpoch ? this.workspaceEpoch() : "",
          ]);
          return { tasks, snapshot, subtasks, workspaces, epoch };
        }))
        .subscribe({ next: ({ tasks, snapshot, subtasks, workspaces, epoch }) => {
          onEpoch?.(epoch);
          onTasks(tasks); onTags(snapshot); onSubtasks?.(subtasks); if (workspaces) onWorkspaces?.(workspaces);
        },
          error: (error) => onError(toStorageError(error)) })
      : this.repositories.tasks.observe().subscribe({ next: onTasks, error: onError });
    return () => subscription.unsubscribe();
  }
}
