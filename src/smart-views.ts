import { useEffect, useState } from "react";
import type { Task } from "./data/models";
import { localCalendarDate } from "./task-details";

export type SmartScope = { kind: "today" | "upcoming" | "completed"; day: string; segment?: "overdue" | "due" };
export type SmartGroup = { label: string; rank: number };

export const dueDate = (task: Task): string => task.dueAt?.slice(0, 10) ?? "";
export const completedOn = (task: Task, day: string): boolean =>
  task.status === "completed" && !!task.completedAt && localCalendarDate(new Date(task.completedAt)) === day;

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function smartMembership(task: Task, scope: SmartScope): boolean {
  const date = dueDate(task), day = scope.day;
  if (scope.kind === "completed") return task.status === "completed";
  if (scope.kind === "upcoming") return task.status === "active" && date > day;
  if (scope.segment === "overdue") return task.status === "active" && !!date && date < day;
  if (scope.segment === "due") return task.status === "active" && date === day;
  if (task.status === "completed") return completedOn(task, day) || date === day || (!date && !task.completedAt);
  return task.status === "active" && (!date || date <= day);
}

export function smartGroup(task: Task, scope: SmartScope): SmartGroup {
  const date = dueDate(task), day = scope.day;
  if (scope.kind === "upcoming") {
    if (date === addDays(day, 1)) return { label: "Tomorrow", rank: 0 };
    if (date <= addDays(day, 7)) return { label: "Next seven days", rank: 1 };
    return { label: "Later", rank: 2 };
  }
  if (task.status === "completed") {
    if (completedOn(task, day)) return { label: "Completed today", rank: 3 };
    if (date === day) return { label: "Completed tasks due today", rank: 4 };
    return { label: "Completed without a recorded date", rank: 5 };
  }
  if (date && date < day) return { label: "Overdue", rank: 0 };
  if (date === day) return { label: "Due today", rank: 1 };
  return { label: "No due date", rank: 2 };
}

export function dashboardStats(tasks: Task[], day: string, archived: ReadonlySet<string>) {
  const stats = { active: 0, due: 0, overdue: 0, upcoming: 0, completed: 0, completedToday: 0, dueCompleted: 0 };
  const attention: Task[] = [], upcoming: Task[] = [];
  for (const task of tasks) {
    const date = dueDate(task);
    const outsideWorkload = !!task.projectId && archived.has(task.projectId);
    if (task.status === "completed") {
      stats.completed++;
      if (completedOn(task, day)) stats.completedToday++;
      if (!outsideWorkload && date === day) stats.dueCompleted++;
    } else if (task.status === "active" && !outsideWorkload) {
      stats.active++;
      if (date === day) { stats.due++; attention.push(task); }
      else if (date && date < day) { stats.overdue++; attention.push(task); }
      else if (date > day) { stats.upcoming++; upcoming.push(task); }
    }
  }
  const byDate = (a: Task, b: Task) => dueDate(a).localeCompare(dueDate(b)) || a.order - b.order || a.id.localeCompare(b.id);
  return { ...stats, attention: attention.sort(byDate).slice(0, 5), upcomingTasks: upcoming.sort(byDate).slice(0, 5) };
}

export function untilClockCheck(now: Date): number {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(1, Math.min(midnight.getTime() - now.getTime(), 15 * 60 * 1000));
}

function localClock(now: Date) {
  return { day: localCalendarDate(now), zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}

export function useLocalClock() {
  const [clock, setClock] = useState(() => localClock(new Date()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      const now = new Date();
      const next = localClock(now);
      setClock((current) => current.day === next.day && current.zone === next.zone ? current : next);
      timer = setTimeout(refresh, untilClockCheck(now));
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, []);
  return clock;
}

export function useLocalDay(): string { return useLocalClock().day; }
