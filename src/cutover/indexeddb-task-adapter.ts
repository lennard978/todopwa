import type { Subscription } from "dexie";
import { StorageError } from "../data/errors";
import type { Task } from "../data/models";
import type { TodoRepositories } from "../data/repositories";
import type { TodoDatabase } from "../data/database";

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

  async create(title: string): Promise<Task> {
    const trimmed = title.trim();
    if (!trimmed) {
      throw new StorageError("validation-failed", "A task title is required.");
    }
    let existing = await this.list();
    let firstOrder = existing[0]?.order ?? 1000;
    if (existing.length > 0 && firstOrder <= 0) {
      await this.reorder(existing);
      existing = await this.list();
      firstOrder = existing[0]?.order ?? 1000;
    }
    return this.repositories.tasks.create({
      title: trimmed,
      notes: null,
      status: "active",
      priority: 0,
      projectId: null,
      listId: null,
      categoryId: null,
      dueAt: null,
      completedAt: null,
      order: firstOrder / 2,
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

  observe(onTasks: TaskListener, onError: ErrorListener): () => void {
    const subscription: Subscription = this.repositories.tasks
      .observe()
      .subscribe({ next: onTasks, error: onError });
    return () => subscription.unsubscribe();
  }
}
