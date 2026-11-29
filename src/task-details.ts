import type { Tag, Task, TaskPriority, TaskTag } from "./data/models";

export const DESCRIPTION_LIMIT = 20_000;
export const TAG_NAME_LIMIT = 100;
export const priorityLabels: Record<TaskPriority, string> = {
  0: "None", 1: "Low", 2: "Medium", 3: "High", 4: "Urgent",
};

export interface TagChoice { id: string | null; name: string }
export interface TaskDetails {
  notes: string;
  priority: TaskPriority;
  dueDate: string;
  tags: TagChoice[];
}

export interface TagSnapshot { tags: Tag[]; links: TaskTag[] }
export const emptyDetails: TaskDetails = { notes: "", priority: 0, dueDate: "", tags: [] };
export const normalizeTagName = (name: string): string => name.trim().normalize("NFC").toLowerCase().normalize("NFC");

export function validDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function localCalendarDate(now: Date): string {
  return [String(now.getFullYear()).padStart(4, "0"), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}

export function dateStatus(date: string, completed: boolean, today: string): string {
  if (completed || !date) return "";
  if (date === today) return "Due today";
  return date < today ? "Overdue" : "";
}

export function taskDetails(task: Task, tags: TagChoice[]): TaskDetails {
  return {
    notes: task.notes ?? "",
    priority: task.priority ?? 0,
    dueDate: task.dueAt?.slice(0, 10) ?? "",
    tags,
  };
}

export function tagsByTask({ tags, links }: TagSnapshot): Map<string, TagChoice[]> {
  const names = new Map(tags.map(({ id, name }) => [id, name]));
  const byTask = new Map<string, TagChoice[]>();
  for (const { taskId, tagId, deletedAt } of links) {
    const name = names.get(tagId);
    if (!name || deletedAt !== null) continue;
    const selected = byTask.get(taskId);
    if (selected) selected.push({ id: tagId, name });
    else byTask.set(taskId, [{ id: tagId, name }]);
  }
  return byTask;
}

export const linkVersions = (links: TaskTag[], taskId: string): string =>
  JSON.stringify(links.filter((link) => link.taskId === taskId && link.deletedAt === null)
    .map(({ id, tagId, revision }) => [id, tagId, revision]).sort(([left], [right]) => String(left).localeCompare(String(right))));

export function detailsError(details: TaskDetails): string | null {
  if (details.notes.length > DESCRIPTION_LIMIT) return "Description must be 20,000 characters or fewer.";
  if (details.dueDate && !validDateOnly(details.dueDate)) return "Enter a valid due date.";
  if (details.tags.some(({ name }) => !name.trim() || name.trim().length > TAG_NAME_LIMIT || normalizeTagName(name).length > TAG_NAME_LIMIT)) {
    return "Tag names must be between 1 and 100 characters.";
  }
  return null;
}
