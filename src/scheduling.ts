import type { RecurrenceRule, Reminder, Task, TaskOccurrence } from "./data/models";
import { localCalendarDate, validDateOnly } from "./task-details";

export const DISABLED_SCHEDULE = "0001-01-01T00:00:00.000Z";
export const utcDay = (day: string): string => `${day}T00:00:00.000Z`;
const dayMs = 86_400_000;
const date = (day: string): Date => new Date(utcDay(day));
const encode = (value: Date): string => value.toISOString().slice(0, 10);
const between = (from: string, to: string): number => Math.round((date(to).getTime() - date(from).getTime()) / dayMs);
export function shiftDay(day: string, by: number): string {
  return encode(new Date(date(day).getTime() + by * dayMs));
}
export const weekStart = (day: string): string => shiftDay(day, -((date(day).getUTCDay() + 6) % 7));
export const monthStart = (day: string): string => day.slice(0, 7) + "-01";
export function monthOffset(day: string, by: number): string {
  const value = date(monthStart(day));
  value.setUTCMonth(value.getUTCMonth() + by);
  return encode(value);
}
export function calendarDays(day: string, mode: "month" | "week"): string[] {
  const start = weekStart(mode === "week" ? day : monthStart(day));
  return Array.from({ length: mode === "week" ? 7 : 42 }, (_, index) => shiftDay(start, index));
}
export const scheduleFields = (rule: RecurrenceRule) => ({
  frequency: rule.frequency, interval: rule.interval, daysOfWeek: rule.daysOfWeek, monthDay: rule.monthDay,
  endsAt: rule.endsAt, occurrenceCount: rule.occurrenceCount,
});
export type ScheduleFields = ReturnType<typeof scheduleFields>;

function clampedDay(value: Date, requested: number): number {
  const next = new Date(value);
  next.setUTCMonth(value.getUTCMonth() + 1, 0);
  return Math.min(requested, next.getUTCDate());
}

export function onSchedule(day: string, anchor: string, rule: ScheduleFields): boolean {
  if (day < anchor || rule.endsAt === DISABLED_SCHEDULE || (rule.endsAt && day > rule.endsAt.slice(0, 10))) return false;
  const available = rule.occurrenceCount ?? Infinity;
  const elapsed = between(anchor, day);
  const value = date(day), start = date(anchor);
  if (rule.frequency === "daily") return elapsed % rule.interval === 0 && elapsed / rule.interval < available;
  if (rule.frequency === "weekly") {
    const week = between(weekStart(anchor), weekStart(day)) / 7, weekday = value.getUTCDay();
    const days = [...new Set(rule.daysOfWeek)];
    if (week % rule.interval !== 0 || !days.includes(weekday)) return false;
    const weekdayIndex = (n: number) => (n + 6) % 7;
    const selected = weekdayIndex(weekday);
    const elapsedFirstWeek = days.filter((n) => weekdayIndex(n) < weekdayIndex(start.getUTCDay())).length;
    const ordinal = (week / rule.interval) * days.length + days.filter((n) => weekdayIndex(n) <= selected).length - elapsedFirstWeek;
    return ordinal <= available;
  }
  if (rule.frequency === "monthly") {
    const months = (value.getUTCFullYear() - start.getUTCFullYear()) * 12 + value.getUTCMonth() - start.getUTCMonth();
    return months % rule.interval === 0 && months / rule.interval < available &&
      value.getUTCDate() === clampedDay(value, rule.monthDay ?? start.getUTCDate());
  }
  const years = value.getUTCFullYear() - start.getUTCFullYear();
  return years % rule.interval === 0 && years / rule.interval < available && value.getUTCMonth() === start.getUTCMonth() &&
    value.getUTCDate() === clampedDay(value, start.getUTCDate());
}

export function occurrenceDays(anchor: string, rule: ScheduleFields, from: string, through: string): string[] {
  if (!validDateOnly(anchor) || !validDateOnly(from) || !validDateOnly(through)) return [];
  const first = anchor > from ? anchor : from;
  const count = Math.max(0, Math.min(63, between(first, through) + 1));
  return Array.from({ length: count }, (_, index) => shiftDay(first, index)).filter((day) => onSchedule(day, anchor, rule));
}

export function localReminderInstant(input: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) return null;
  const value = new Date(input);
  return Number.isFinite(value.getTime()) && reminderInput(value.toISOString()) === input ? value.toISOString() : null;
}
export function reminderInput(instant: string): string {
  const value = new Date(instant);
  return `${localCalendarDate(value)}T${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;
}

export interface SchedulingSnapshot { rules: RecurrenceRule[]; occurrences: TaskOccurrence[]; reminders: Reminder[] }
export const emptyScheduling: SchedulingSnapshot = { rules: [], occurrences: [], reminders: [] };
export function projectSchedule(tasks: Task[], snapshot: SchedulingSnapshot) {
  const originals = new Map(tasks.map((item) => [item.id, item]));
  const rules = new Map(snapshot.rules.map((rule) => [rule.taskId, rule]));
  const projected = new Map<string, TaskOccurrence>();
  const completedDays = new Set(snapshot.occurrences.filter((entry) => entry.completedAt && !entry.skippedAt)
    .map((entry) => `${entry.taskId}/${entry.scheduledFor.slice(0, 10)}`));
  const rows = tasks.filter((item) => {
    const rule = rules.get(item.id);
    return !rule || (rule.endsAt === DISABLED_SCHEDULE && !completedDays.has(`${item.id}/${item.dueAt?.slice(0, 10)}`));
  });
  for (const occurrence of snapshot.occurrences) {
    const parent = originals.get(occurrence.taskId), rule = rules.get(occurrence.taskId);
    if (!parent || !rule || occurrence.skippedAt || (!occurrence.completedAt &&
      (parent.status !== "active" || !parent.dueAt || !onSchedule(occurrence.scheduledFor.slice(0, 10), parent.dueAt.slice(0, 10), rule)))) continue;
    projected.set(occurrence.id, occurrence);
    rows.push({ ...parent, id: occurrence.id, dueAt: occurrence.scheduledFor, completedAt: occurrence.completedAt,
      status: occurrence.completedAt ? "completed" : "active" });
  }
  return { rows, projected, rules };
}
