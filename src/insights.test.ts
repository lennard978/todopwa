import type { Category, Project, RecurrenceRule, Subtask, Task, TaskList, TaskOccurrence, TaskTag } from "./data/models";
import { change, comparisonPeriod, completionTrend, rate, resolvePeriod, summarizeInsights, type InsightsData } from "./insights";

const today = "2024-03-10";
const time = "2024-03-10T04:30:00.000Z";
const fields = { createdAt: time, updatedAt: time, revision: 1, deletedAt: null, deletionBatchId: null };
const task = (id: string, overrides: Partial<Task> = {}): Task => ({
  ...fields, id, title: id, status: "active", order: 0, priority: 4, notes: null, projectId: null,
  listId: null, categoryId: null, dueAt: null, completedAt: null, ...overrides,
});
const fixture = (): InsightsData => ({
  tasks: [], subtasks: [], workspaces: { projects: [], lists: [], categories: [] }, tags: { tags: [], links: [] },
  scheduling: { rules: [], occurrences: [], reminders: [] },
});
const period = { start: "2024-03-10", end: today };
const previous = { start: "2024-03-09", end: "2024-03-09" };

test("empty snapshots keep all current and period statistics at zero", () => {
  expect(summarizeInsights(fixture(), "workspaces", today, period, previous, false, "UTC")).toMatchObject({
    current: { active: 0, completed: 0, overdue: 0 }, created: 0, ordinary: 0, recurring: 0, earlier: 0,
    eligibleOccurrences: 0, subtaskTotal: 0, projects: [], trend: [{ label: today, count: 0 }],
  });
});

test("inclusive calendar ranges handle month, year and leap boundaries", () => {
  expect(resolvePeriod("7", "2024-03-01", period)).toEqual({ start: "2024-02-24", end: "2024-03-01" });
  expect(resolvePeriod("7", "2025-01-03", period)).toEqual({ start: "2024-12-28", end: "2025-01-03" });
  expect(resolvePeriod("month", today, period)).toEqual({ start: "2024-03-01", end: today });
  expect(resolvePeriod("custom", today, { start: "2024-02-30", end: today })).toBeNull();
  expect(resolvePeriod("custom", today, { start: today, end: "2024-03-09" })).toBeNull();
  expect(resolvePeriod("custom", today, { start: today, end: "2024-03-11" })).toBeNull();
  expect(resolvePeriod("all", today, period)).toEqual({ start: "0001-01-01", end: today });
});

test("compares adjacent equal-length periods without dividing by zero", () => {
  expect(comparisonPeriod("today", period)).toEqual(previous);
  expect(comparisonPeriod("month", { start: "2024-03-01", end: today })).toEqual({
    start: "2024-02-20", end: "2024-02-29",
  });
  expect(comparisonPeriod("all", period)).toBeNull();
  expect(change(3, 0)).toEqual({ absolute: 3, percent: null });
  expect(change(3, 2)).toEqual({ absolute: 1, percent: 50 });
  expect(rate(0, 0)).toBeNull();
});

test("bins completion activity, preserves zero days, and bounds very long charts", () => {
  expect(completionTrend(["2024-03-09"], { start: "2024-03-08", end: today }, false)).toEqual([
    { label: "2024-03-08", count: 0 }, { label: "2024-03-09", count: 1 }, { label: today, count: 0 },
  ]);
  expect(completionTrend([today], { start: "2024-02-01", end: today }, false).at(-1))
    .toEqual({ label: "2024-03-07 to 2024-03-10", count: 1 });
  expect(completionTrend([], period, true)).toEqual([]);
  expect(completionTrend([today], { start: "0001-01-01", end: today }, false).length).toBeLessThan(82);
});

test("uses actual completion instants across DST and timezone shifts and never substitutes update time", () => {
  const data = fixture();
  data.tasks = [
    task("timed", { status: "completed", completedAt: time, dueAt: "2024-03-09T00:00:00Z" }),
    task("legacy", { status: "completed" }),
    task("overdue", { dueAt: "2024-03-09T00:00:00Z" }),
    task("undated"), task("reopened"), task("removed", { deletedAt: time }),
  ];
  expect(summarizeInsights(data, "workspaces", today, period, previous, false, "UTC")).toMatchObject({
    current: { active: 3, completed: 2, overdue: 1 }, unknown: 1, ordinary: 1, earlier: 0, late: 1,
    deadlines: { overdue: 1, undated: 2 }, created: 5, priority: [0, 0, 0, 0, 3],
  });
  expect(summarizeInsights(data, "workspaces", today, period, previous, false, "America/New_York"))
    .toMatchObject({ unknown: 1, ordinary: 0, earlier: 1, created: 0 });
  expect(summarizeInsights(data, "workspaces", "2024-03-09", previous, null, false, "America/New_York"))
    .toMatchObject({ onTime: 1, late: 0 });
});

test("counts recorded recurrence activity without its template and excludes future pending from rate", () => {
  const data = fixture();
  data.tasks = [task("series", { dueAt: "2024-03-09T00:00:00.000Z" })];
  const rule: RecurrenceRule = { ...fields, id: "rule", taskId: "series", frequency: "daily", interval: 1,
    daysOfWeek: [], monthDay: null, endsAt: null, occurrenceCount: null };
  const occurrence = (day: string, overrides: Partial<TaskOccurrence> = {}): TaskOccurrence => ({
    ...fields, id: day, taskId: "series", recurrenceRuleId: rule.id, scheduledFor: `${day}T00:00:00Z`,
    completedAt: null, skippedAt: null, ...overrides,
  });
  data.scheduling.rules = [rule];
  data.scheduling.occurrences = [occurrence("2024-03-09", { completedAt: time }),
    occurrence(today, { skippedAt: time }), occurrence("2024-03-11")];
  expect(summarizeInsights(data, "workspaces", today, { start: "2024-03-09", end: today }, null, false, "UTC"))
    .toMatchObject({ ordinary: 0, recurring: 1, skipped: 1, schedules: 1, pending: 1, eligibleOccurrences: 2,
      scheduledCompleted: 1, current: { active: 1, completed: 0, overdue: 0 } });
});

test("scopes by project, list, category, Inbox and archive and supports overlapping tags and subtasks", () => {
  const data = fixture();
  const project = (id: string, archivedAt: string | null): Project =>
    ({ ...fields, id, name: id, order: 0, description: null, color: null, archivedAt });
  const list = (id: string, projectId: string): TaskList =>
    ({ ...fields, id, projectId, name: id, order: 0, color: null });
  const category: Category = { ...fields, id: "cat", name: "cat", color: null, order: 0 };
  data.workspaces = { projects: [project("p", null), project("archive", time)], lists: [
    list("l", "p"), list("sibling", "p"), list("old", "archive"),
  ], categories: [category] };
  data.tasks = [
    task("inbox"), task("inside", { listId: "l", categoryId: "cat", projectId: "p" }),
    task("sibling", { listId: "sibling", projectId: "p" }), task("archived", { listId: "old", projectId: "archive" }),
  ];
  const tag = (id: string): TaskTag => ({ ...fields, id, taskId: "inside", tagId: id });
  data.tags.links = [tag("tag1"), tag("tag2")];
  const subtask: Subtask = { ...fields, id: "sub", taskId: "inside", checked: true, title: "step", order: 0 };
  data.subtasks = [subtask];
  const evaluate = (scope: Parameters<typeof summarizeInsights>[1]) =>
    summarizeInsights(data, scope, today, period, null, false, "UTC");
  expect(evaluate("workspaces")).toMatchObject({ current: { active: 3 }, placement: { inbox: 1, organized: 2 } });
  expect(evaluate("inbox").current.active).toBe(1);
  expect(evaluate("project:p").current.active).toBe(2);
  expect(evaluate("project:archive").current.active).toBe(1);
  expect(evaluate("list:l")).toMatchObject({ current: { active: 1 }, subtaskTotal: 1, subtaskCompleted: 1,
    projects: [{ active: 1, lists: 1 }] });
  expect(evaluate("category:cat").tags).toEqual(new Map([
    ["tag1", { active: 1, completed: 0, overdue: 0 }], ["tag2", { active: 1, completed: 0, overdue: 0 }],
  ]));
  expect(evaluate("tag:tag1").current.active).toBe(1);
});
