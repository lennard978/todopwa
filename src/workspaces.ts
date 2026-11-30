import type { Category, Project, Task, TaskList } from "./data/models";

export interface Workspaces { projects: Project[]; lists: TaskList[]; categories: Category[] }
export const emptyWorkspaces: Workspaces = { projects: [], lists: [], categories: [] };
export interface Assignment { listId: string | null; categoryId: string | null }
export type TaskScope = { kind: "inbox" } | { kind: "list" | "project"; id: string };
export type WorkspaceKind = "project" | "list" | "category";
export type WorkspaceRecord = Project | TaskList | Category;
export interface WorkspaceFields { name: string; description: string; color: string; projectId: string | null }
export type WorkspaceAction =
  | { type: "save"; kind: WorkspaceKind; record: WorkspaceRecord | null; fields: WorkspaceFields }
  | { type: "archive"; project: Project }
  | { type: "delete"; kind: WorkspaceKind; record: WorkspaceRecord }
  | { type: "move"; kind: "project" | "list"; siblings: WorkspaceRecord[]; index: number; direction: -1 | 1 };

export function inTaskScope(task: Task, scope?: TaskScope): boolean {
  if (!scope) return true;
  if (scope.kind === "project") return task.projectId === scope.id && task.listId !== null;
  return task.listId === (scope.kind === "inbox" ? null : scope.id);
}

export const workspaceHref = (kind: "project" | "list", id: string): string => `#/projects/${kind}/${encodeURIComponent(id)}`;

export function projectCounts(tasks: Task[]): Map<string, { completed: number; active: number }> {
  const counts = new Map<string, { completed: number; active: number }>();
  for (const task of tasks) {
    if (!task.projectId || task.listId === null) continue;
    const count = counts.get(task.projectId) ?? { completed: 0, active: 0 };
    if (task.status === "completed") count.completed++;
    else if (task.status === "active") count.active++;
    counts.set(task.projectId, count);
  }
  return counts;
}
