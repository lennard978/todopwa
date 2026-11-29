import { liveQuery, type Subscription } from "dexie";
import { StorageConflictError, StorageError, StorageNotFoundError, toStorageError } from "../data/errors";
import type { Task } from "../data/models";
import type { TodoRepositories } from "../data/repositories";
import type { TodoDatabase } from "../data/database";
import { detailsError, emptyDetails, linkVersions, normalizeTagName, type TagSnapshot, type TaskDetails } from "../task-details";

export type TaskListener = (tasks: Task[]) => void;
export type ErrorListener = (error: StorageError) => void;

export class IndexedDbTaskAdapter {
  constructor(
    private readonly database: TodoDatabase,
    private readonly repositories: TodoRepositories,
    private readonly now: () => string = () => new Date().toISOString()
  ) {}

  list(): Promise<Task[]> {
    return this.repositories.tasks.list();
  }

  create(title: string): Promise<Task> {
    return this.createDetailed(title, emptyDetails);
  }

  async createDetailed(title: string, details: TaskDetails): Promise<Task> {
    const trimmed = title.trim();
    if (!trimmed) {
      throw new StorageError("validation-failed", "A task title is required.");
    }
    return this.atomicDetails(details, async () => {
      let existing = await this.list();
      if ((existing[0]?.order ?? 1000) <= 0) {
        existing = await this.reorder(existing);
      }
      const task = await this.repositories.tasks.create({
        ...this.detailFields(trimmed, details),
        status: "active",
        projectId: null,
        listId: null,
        categoryId: null,
        completedAt: null,
        order: (existing[0]?.order ?? 1000) / 2,
      });
      await this.syncTags(task.id, details);
      return task;
    });
  }

  async saveDetails(id: string, revision: number, expectedLinks: string, title: string, details: TaskDetails): Promise<Task> {
    return this.atomicDetails(details, async () => {
      const current = await this.repositories.tasks.get(id);
      if (!current || current.deletedAt !== null) throw new StorageNotFoundError(id);
      if (current.revision !== revision) throw new StorageConflictError(id, revision, current.revision);
      const links = await this.database.taskTags.where("taskId").equals(id).toArray();
      if (linkVersions(links, id) !== expectedLinks) throw new StorageError("conflict", "Task tags changed in another tab.");
      const task = await this.repositories.tasks.update(id, revision, this.detailFields(title.trim(), details, current.dueAt));
      await this.syncTags(id, details);
      return task;
    });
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

  delete(task: Task): Promise<Task> {
    return this.repositories.tasks.softDelete(task.id, task.revision);
  }

  async clear(tasks: Task[]): Promise<void> {
    await this.database.transaction("rw", this.database.tables, async () => {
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

  observe(onTasks: TaskListener, onError: ErrorListener, onTags?: (snapshot: TagSnapshot) => void): () => void {
    const subscription: Subscription = onTags
      ? liveQuery(() => this.database.transaction("r", [this.database.tasks, this.database.tags, this.database.taskTags],
        async () => ({ tasks: await this.list(), snapshot: await this.tagSnapshot() })))
        .subscribe({ next: ({ tasks, snapshot }) => { onTasks(tasks); onTags(snapshot); }, error: (error) => onError(toStorageError(error)) })
      : this.repositories.tasks.observe().subscribe({ next: onTasks, error: onError });
    return () => subscription.unsubscribe();
  }
}
