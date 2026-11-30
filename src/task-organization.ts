import type { Subtask, Task as IndexedTask } from "./data/models";
import type { TaskDetails } from "./task-details";
import type { Task } from "./types";

export const sorts = {
  manual: "Manual order", title: "Title A–Z", reverseTitle: "Title Z–A", priority: "Priority",
  due: "Due date", newest: "Newest created", oldest: "Oldest created", updated: "Recently updated",
  completed: "Completion time",
} as const;
export type Sort = keyof typeof sorts;
export const legacySorts: Sort[] = ["manual", "title", "reverseTitle"];
export const sortOptions = Object.keys(sorts) as Sort[];
export const SORT_KEY = "todopwa:task-sort";
export const readSort = (): Sort => {
  try {
    const value = localStorage.getItem(SORT_KEY);
    if (value && Object.hasOwn(sorts, value)) return value as Sort;
  } catch { /* Preferences are optional. */ }
  return "manual";
};

export const filterOptions = {
  status: { all: "All statuses", active: "Active", completed: "Completed" },
  priority: { all: "All priorities", 0: "None", 1: "Low", 2: "Medium", 3: "High", 4: "Urgent" },
  due: { all: "Any due date", overdue: "Overdue", today: "Today", upcoming: "Upcoming", none: "No due date" },
  subtasks: { all: "All subtask states", has: "Has subtasks", incomplete: "Has incomplete subtasks", none: "No subtasks" },
} as const;
export type Filters = { [Key in keyof typeof filterOptions]: string } &
  { tags: string[]; untagged: boolean; category: string };
export const emptyFilters: Filters = { status: "all", priority: "all", due: "all", subtasks: "all", tags: [], untagged: false, category: "" };
export const hasFilters = (filters: Filters): boolean =>
  filters.status !== "all" || filters.priority !== "all" || filters.due !== "all" ||
  filters.subtasks !== "all" || filters.tags.length > 0 || filters.untagged || !!filters.category;

export const searchText = (value: string): string => value.normalize("NFKC").toLowerCase();
export const searchTerms = (value: string): string[] => searchText(value.trim()).split(/\s+/u).filter(Boolean);
const titleCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export interface TaskResult {
  item: Task;
  details: TaskDetails | undefined;
  record: IndexedTask | undefined;
  subtasks: Subtask[];
  search: string;
  position: number;
}

const compareTasks: Record<Exclude<Sort, "manual">, (a: TaskResult, b: TaskResult) => number> = {
  title: (a, b) => titleCollator.compare(a.item.title, b.item.title),
  reverseTitle: (a, b) => titleCollator.compare(b.item.title, a.item.title),
  priority: (a, b) => (b.details?.priority ?? 0) - (a.details?.priority ?? 0),
  due: (a, b) => (a.details?.dueDate || "\uffff").localeCompare(b.details?.dueDate || "\uffff"),
  newest: (a, b) => (b.record?.createdAt ?? "").localeCompare(a.record?.createdAt ?? ""),
  oldest: (a, b) => (a.record?.createdAt ?? "").localeCompare(b.record?.createdAt ?? ""),
  updated: (a, b) => (b.record?.updatedAt ?? "").localeCompare(a.record?.updatedAt ?? ""),
  completed: (a, b) => (b.record?.completedAt ?? "").localeCompare(a.record?.completedAt ?? ""),
};

export function indexTasks(items: Task[], details: ReadonlyMap<string, TaskDetails> | undefined, records: IndexedTask[],
  subtasks: ReadonlyMap<string, Subtask[]>): TaskResult[] {
  const byId = new Map(records.map((record) => [record.id, record]));
  return items.map((item, position) => {
    const rich = details?.get(item.id);
    const children = subtasks.get(item.id) ?? [];
    return { item, details: rich, record: byId.get(item.id), subtasks: children, position,
      search: searchText([item.title, rich?.notes, ...(rich?.tags.map(({ name }) => name) ?? []),
        ...children.map(({ title }) => title)].join("\n")) };
  });
}

function matchesFilters({ item, details, subtasks, record }: TaskResult, filters: Filters, today: string): boolean {
  if ((filters.status === "completed" && !item.checked) || (filters.status === "active" && item.checked)) return false;
  if (filters.priority !== "all" && Number(filters.priority) !== details?.priority) return false;
  if (filters.category && (record?.categoryId ?? "none") !== filters.category) return false;
  const date = details?.dueDate;
  if (filters.due === "overdue" && (!date || date >= today || item.checked)) return false;
  if (filters.due === "today" && date !== today) return false;
  if (filters.due === "upcoming" && (!date || date <= today)) return false;
  if (filters.due === "none" && date) return false;
  const tags = details?.tags ?? [];
  if (filters.untagged && tags.length) return false;
  if (filters.tags.length && !tags.some(({ id }) => id !== null && filters.tags.includes(id))) return false;
  if (filters.subtasks === "has" && !subtasks.length) return false;
  if (filters.subtasks === "none" && subtasks.length) return false;
  return filters.subtasks !== "incomplete" || subtasks.some(({ checked }) => !checked);
}

export function organizeTasks(items: TaskResult[], query: string, filters: Filters, sort: Sort, today: string): Task[] {
  const terms = searchTerms(query);
  const results = items.filter((entry) => terms.every((term) => entry.search.includes(term)) && matchesFilters(entry, filters, today));
  if (sort !== "manual") results.sort((a, b) => compareTasks[sort](a, b) || a.position - b.position);
  return results.map(({ item }) => item);
}

export function moveItem<T>(items: readonly T[], index: number, direction: -1 | 1): T[] {
  const next = [...items];
  const from = next[index], to = next[index + direction];
  if (from !== undefined && to !== undefined) {
    next[index] = to;
    next[index + direction] = from;
  }
  return next;
}
