import type { Subtask, Task } from "./data/models";
import { DISABLED_SCHEDULE, projectSchedule, type SchedulingSnapshot } from "./scheduling";
import { addDays, dueDate } from "./smart-views";
import { validDateOnly, type TagSnapshot } from "./task-details";
import type { Workspaces } from "./workspaces";

export const presets = [
  ["today", "Today"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"],
  ["month", "This month"], ["all", "All time"], ["custom", "Custom range"],
] as const;
export type Preset = typeof presets[number][0];
export interface Period { start: string; end: string }
export interface InsightsData {
  tasks: Task[];
  subtasks: Subtask[];
  workspaces: Workspaces;
  tags: TagSnapshot;
  scheduling: SchedulingSnapshot;
}
export type InsightsScope = "workspaces" | "inbox" | `project:${string}` | `list:${string}` |
  `category:${string}` | `tag:${string}`;
const firstDay = "0001-01-01";
const epoch = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;
const span = ({ start, end }: Period) => epoch(end) - epoch(start) + 1;
const within = (day: string, period: Period | null) => !!day && !!period && day >= period.start && day <= period.end;

export function resolvePeriod(preset: Preset, today: string, custom: Period): Period | null {
  if (preset === "custom") {
    return validDateOnly(custom.start) && validDateOnly(custom.end) && custom.start <= custom.end && custom.end <= today
      ? custom : null;
  }
  const start = preset === "all" ? firstDay : preset === "month" ? `${today.slice(0, 7)}-01` :
    preset === "today" ? today : addDays(today, 1 - Number(preset));
  return { start: validDateOnly(start) ? start : firstDay, end: today };
}

export const rate = (numerator: number, denominator: number) => denominator ? 100 * numerator / denominator : null;

export function comparisonPeriod(preset: Preset, period: Period): Period | null {
  if (preset === "all") return null;
  const start = addDays(period.start, -span(period));
  return validDateOnly(start) ? { start, end: addDays(period.start, -1) } : null;
}

export const change = (current: number, previous: number) => ({ absolute: current - previous,
  percent: previous ? 100 * (current - previous) / previous : null });

export function completionTrend(days: string[], period: Period, allTime: boolean) {
  if (allTime && !days.length) return [];
  const start = allTime ? days.reduce((first, day) => day < first ? day : first, period.end) : period.start;
  const length = span({ start, end: period.end });
  const granularity = length <= 31 ? "day" : length <= 126 ? "week" : length <= 730 ? "month" : "year";
  const yearStep = Math.ceil((length / 365) / 80);
  const yearLabel = (year: number) => String(year).padStart(4, "0");
  const firstYear = Number(start.slice(0, 4));
  const bucket = (day: string): string => {
    if (granularity === "year") return yearLabel(firstYear + yearStep * Math.floor((Number(day.slice(0, 4)) - firstYear) / yearStep));
    if (granularity === "month") return day.slice(0, 7);
    if (granularity === "week") return addDays(start, 7 * Math.floor((epoch(day) - epoch(start)) / 7));
    return day;
  };
  const counts = new Map<string, number>();
  for (const day of days) {
    const key = bucket(day);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const nextBucket = (key: string) => {
    if (granularity === "year") return yearLabel(Number(key) + yearStep);
    if (granularity === "month") return addDays(`${key}-28`, 4).slice(0, 7);
    return addDays(key, granularity === "week" ? 7 : 1);
  };
  const end = bucket(period.end);
  const groups = [];
  for (let cursor = bucket(start); cursor <= end;) {
    const label = granularity === "week" ? `${cursor} to ${[addDays(cursor, 6), period.end].sort()[0]}` :
      granularity === "year" && yearStep > 1 ? `${cursor} to ${yearLabel(Math.min(Number(cursor) + yearStep - 1, Number(period.end.slice(0, 4))))}` : cursor;
    groups.push({ label, count: counts.get(cursor) ?? 0 });
    if (cursor === end) break;
    cursor = nextBucket(cursor);
  }
  return groups;
}

const counts = () => ({ active: 0, completed: 0, overdue: 0 });
type Counts = ReturnType<typeof counts>;

export function summarizeInsights(data: InsightsData, scope: InsightsScope, today: string, period: Period | null,
  previous: Period | null, allTime: boolean, zone?: string) {
  const formatter = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  const timestampDay = (timestamp: string | null) => timestamp && Number.isFinite(Date.parse(timestamp))
    ? formatter.format(new Date(timestamp)).padStart(10, "0") : "";
  const { workspaces, scheduling } = data;
  const kind = scope.split(":", 1)[0];
  const id = scope.slice(scope.indexOf(":") + 1);
  const archived = new Set(workspaces.projects.filter((project) => project.archivedAt).map(({ id }) => id));
  const explicitProject = kind === "project" ? id : kind === "list" ? workspaces.lists.find((list) => list.id === id)?.projectId : null;
  const tagged = kind === "tag" ? new Set(data.tags.links.filter((link) => !link.deletedAt && link.tagId === id)
    .map(({ taskId }) => taskId)) : null;
  const tasks = data.tasks.filter((task) => !task.deletedAt && task.status !== "cancelled" &&
    (!task.projectId || !archived.has(task.projectId) || task.projectId === explicitProject) &&
    (kind === "inbox" ? task.listId === null : kind === "project" ? task.projectId === id : kind === "list" ? task.listId === id :
      kind === "category" ? task.categoryId === id : !tagged || tagged.has(task.id)));
  const taskMap = new Map(tasks.map((task) => [task.id, task]));
  const liveSchedule = { ...scheduling, rules: scheduling.rules.filter((rule) => !rule.deletedAt && taskMap.has(rule.taskId)),
    occurrences: scheduling.occurrences.filter((entry) => !entry.deletedAt && taskMap.has(entry.taskId)) };
  const projected = projectSchedule(tasks, liveSchedule);
  const activeSchedules = new Set(tasks.filter((task) => {
    const rule = projected.rules.get(task.id);
    return task.status === "active" && rule && rule.endsAt !== DISABLED_SCHEDULE;
  }).map(({ id: taskId }) => taskId));
  const nearest = new Map<string, string>();
  for (const occurrence of projected.projected.values()) {
    if (occurrence.completedAt || !activeSchedules.has(occurrence.taskId)) continue;
    const date = occurrence.scheduledFor.slice(0, 10);
    if (!nearest.has(occurrence.taskId) || date < (nearest.get(occurrence.taskId) ?? "")) nearest.set(occurrence.taskId, date);
  }
  const current = counts();
  const priority: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  const deadlines = { overdue: 0, today: 0, upcoming: 0, undated: 0, unmaterialized: 0 };
  const placement = { inbox: 0, organized: 0 };
  const projects = new Map<string, Counts>();
  const categories = new Map<string | null, Counts>();
  const tags = new Map<string, Counts>();
  const links = new Map<string, Set<string>>();
  for (const link of data.tags.links) {
    if (link.deletedAt || !taskMap.has(link.taskId)) continue;
    const assigned = links.get(link.taskId) ?? new Set<string>();
    assigned.add(link.tagId);
    links.set(link.taskId, assigned);
  }
  let created = 0;
  for (const task of tasks) {
    if (within(timestampDay(task.createdAt), period)) created++;
    const active = task.status === "active";
    const due = activeSchedules.has(task.id) ? nearest.get(task.id) ?? "" : dueDate(task);
    const overdue = active && !!due && due < today;
    if (active) {
      priority[task.priority]++;
      placement[task.listId === null ? "inbox" : "organized"]++;
      const bucket = !due ? activeSchedules.has(task.id) ? "unmaterialized" : "undated" :
        overdue ? "overdue" : due === today ? "today" : "upcoming";
      deadlines[bucket]++;
    }
    const increment = (entry: Counts) => { entry[active ? "active" : "completed"]++; if (overdue) entry.overdue++; };
    increment(current);
    if (task.projectId) {
      const entry = projects.get(task.projectId) ?? counts();
      increment(entry);
      projects.set(task.projectId, entry);
    }
    const category = categories.get(task.categoryId) ?? counts();
    increment(category);
    categories.set(task.categoryId, category);
    for (const tagId of links.get(task.id) ?? []) {
      const tag = tags.get(tagId) ?? counts();
      increment(tag);
      tags.set(tagId, tag);
    }
  }

  const dated: string[] = [];
  let ordinary = 0, recurring = 0, skipped = 0, pending = 0, eligiblePending = 0, earlier = 0, unknown = 0;
  let onTime = 0, late = 0, noDueDate = 0;
  for (const row of projected.rows) {
    const occurrence = projected.projected.get(row.id);
    if (row.status !== "completed") {
      if (occurrence) {
        pending++;
        if (within(dueDate(row), period)) eligiblePending++;
      }
      continue;
    }
    const day = timestampDay(row.completedAt);
    if (!day) { unknown++; continue; }
    if (previous && within(day, previous)) earlier++;
    if (!within(day, period)) continue;
    dated.push(day);
    if (occurrence) recurring++;
    else ordinary++;
    const due = dueDate(row);
    if (!due) noDueDate++;
    else if (day <= due) onTime++;
    else late++;
  }
  // Compare like with like: rates use scheduled dates, while activity uses event timestamps.
  let scheduledCompleted = 0, scheduledSkipped = 0;
  for (const entry of liveSchedule.occurrences) {
    if (projected.rules.get(entry.taskId)?.id !== entry.recurrenceRuleId) continue;
    if (within(timestampDay(entry.skippedAt), period)) skipped++;
    if (!within(entry.scheduledFor.slice(0, 10), period)) continue;
    if (entry.skippedAt) scheduledSkipped++;
    else if (entry.completedAt) scheduledCompleted++;
  }
  const subtasks = data.subtasks.filter((task) => !task.deletedAt && taskMap.has(task.taskId));
  const projectProgress = workspaces.projects.filter((project) =>
    (!project.archivedAt || project.id === explicitProject) && (!explicitProject || project.id === explicitProject) &&
    (kind === "workspaces" || kind === "project" || kind === "list" || projects.has(project.id))).map((project) => ({
      project, ...(projects.get(project.id) ?? counts()),
      lists: workspaces.lists.filter((list) => list.projectId === project.id && (kind !== "list" || list.id === id)).length,
    }));
  return {
    current, priority, deadlines, placement, projects: projectProgress, categories, tags, created,
    ordinary, recurring, skipped, pending, schedules: activeSchedules.size, earlier, unknown, onTime, late, noDueDate,
    eligibleOccurrences: scheduledCompleted + scheduledSkipped + eligiblePending, scheduledCompleted,
    trend: period ? completionTrend(dated, period, allTime) : [],
    subtaskTotal: subtasks.length, subtaskCompleted: subtasks.filter(({ checked }) => checked).length,
  };
}
