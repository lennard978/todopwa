import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { CUTOVER_STATE_KEY } from "./cutover/storage-mode";
import type { Task } from "./data/models";
import type { ProductionStorageRuntime } from "./production-storage";
import { addDays, dashboardStats, smartGroup, smartMembership, untilClockCheck, useLocalDay } from "./smart-views";
import { localCalendarDate } from "./task-details";

const day = "2026-12-31";
function task(id: string, due: string | null, patch: Partial<Task> = {}): Task {
  return { id, title: id, notes: null, priority: 0, status: "active", listId: null, projectId: null,
    categoryId: null, completedAt: null, dueAt: due ? `${due}T00:00:00.000Z` : null, order: 1000,
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null, deletionBatchId: null, revision: 0, ...patch };
}

beforeEach(() => localStorage.clear());

test("dashboard separates active workload, due-date completion and recorded completion", () => {
  const records = [
    task("inbox", day), task("overdue", "2026-12-30"), task("future", "2027-01-01"),
    task("undated", null), task("archived", day, { projectId: "archived" }),
    task("finished-due", day, { status: "completed" }),
    task("finished-today", "2026-12-29", { status: "completed", completedAt: new Date(2026, 11, 31, 23, 59).toISOString() }),
  ];
  const archived = new Set(["archived"]);
  expect(dashboardStats(records, day, archived)).toMatchObject({
    active: 4, due: 1, overdue: 1, upcoming: 1, completed: 2, completedToday: 1, dueCompleted: 1,
    attention: [{ id: "overdue" }, { id: "inbox" }], upcomingTasks: [{ id: "future" }],
  });
  expect(dashboardStats([], day, archived)).toMatchObject({ active: 0, due: 0, dueCompleted: 0, completedToday: 0 });
});

test("smart membership groups days around leap dates, year boundaries and DST dates", () => {
  const upcoming = { kind: "upcoming", day } as const;
  const today = { kind: "today", day } as const;
  expect(smartGroup(task("next", "2027-01-01"), upcoming).label).toBe("Tomorrow");
  expect(smartGroup(task("week", "2027-01-07"), upcoming).label).toBe("Next seven days");
  expect(smartGroup(task("later", "2027-01-08"), upcoming).label).toBe("Later");
  expect(smartMembership(task("future", "2027-01-01"), today)).toBe(false);
  expect(smartMembership(task("undated", null), today)).toBe(true);
  expect(smartMembership(task("done", "2027-01-01", { status: "completed" }), upcoming)).toBe(false);
  expect(smartMembership(task("complete", day, { status: "completed" }), { ...today, segment: "overdue" })).toBe(false);
  expect(smartMembership(task("done", null, { status: "completed" }), { kind: "completed", day })).toBe(true);
  expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
  expect(addDays("2026-10-24", 2)).toBe("2026-10-26");
});

test("the local day advances at midnight and rechecks when a tab regains focus", () => {
  vi.useFakeTimers();
  try {
    const midnight = new Date(2026, 11, 31, 23, 59, 59, 998);
    vi.setSystemTime(midnight);
    expect(untilClockCheck(midnight)).toBe(2);
    const { result, unmount } = renderHook(useLocalDay);
    expect(result.current).toBe(day);
    act(() => vi.advanceTimersByTime(2));
    expect(result.current).toBe("2027-01-01");
    vi.setSystemTime(new Date(2027, 0, 2, 3));
    act(() => window.dispatchEvent(new Event("focus")));
    expect(result.current).toBe("2027-01-02");
    unmount();
  } finally { vi.useRealTimers(); }
});

test("legacy Dashboard exposes supported counts and global title search without database loading", async () => {
  location.hash = "";
  localStorage.setItem("items", JSON.stringify([{ id: "a", title: "Café", checked: false }, { id: "b", title: "Finished", checked: true }]));
  const loadRuntime = vi.fn();
  render(<App loadRuntime={loadRuntime} />);
  expect(screen.getByRole("heading", { name: "Dashboard", level: 1 })).toBeVisible();
  expect(screen.getByRole("link", { name: /^Active\s*1$/ })).toBeVisible();
  expect(screen.queryByRole("link", { name: /Overdue/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Global search" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search tasks and workspaces" }), { target: { value: "CAFE\u0301" } });
  fireEvent.click(screen.getByRole("button", { name: "Café" }));
  expect(await screen.findByRole("dialog", { name: "Edit task" })).toBeVisible();
  expect(loadRuntime).not.toHaveBeenCalled();
});

test("indexed Today quick-add uses the local day and failed writes retain input", async () => {
  location.hash = "#/today";
  localStorage.setItem(CUTOVER_STATE_KEY, JSON.stringify({ version: 1, phase: "indexeddb-active",
    fingerprint: "a".repeat(64), activationVerified: true, message: null }));
  const create = vi.fn().mockRejectedValue(new Error("Synthetic failure"));
  const runtime = {
    stateStorage: localStorage, verifyActivation: vi.fn().mockResolvedValue({ valid: true }),
    adapter: { create, observe: vi.fn((publish) => { publish([]); return () => undefined; }) },
  } as unknown as ProductionStorageRuntime;
  render(<App runtime={runtime} />);
  const input = await screen.findByRole("textbox", { name: "Add a task" });
  fireEvent.change(input, { target: { value: "Keep draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Add task" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith("Keep draft", undefined, localCalendarDate(new Date())));
  expect(await screen.findByRole("alert")).toHaveTextContent("could not be added");
  expect(input).toHaveValue("Keep draft");
});
