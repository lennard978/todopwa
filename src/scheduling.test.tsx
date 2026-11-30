import { fireEvent, render, screen } from "@testing-library/react";
import Calendar from "./components/Calendar";
import { calendarDays, localReminderInstant, monthOffset, occurrenceDays, reminderInput, shiftDay, type ScheduleFields } from "./scheduling";
import { emptyWorkspaces } from "./workspaces";

const monthly: ScheduleFields = { frequency: "monthly", interval: 1, daysOfWeek: [], monthDay: null, occurrenceCount: null, endsAt: null };

test("month and week use UTC calendar identity across boundaries and DST dates", () => {
  expect(monthOffset("2026-12-31", 1)).toBe("2027-01-01");
  expect(calendarDays("2028-02-29", "month")).toContain("2028-02-29");
  expect(calendarDays("2026-03-29", "week")).toEqual(Array.from({ length: 7 }, (_, index) => shiftDay("2026-03-23", index)));
  expect(new Set(calendarDays("2026-10-25", "month")).size).toBe(42);
});

test("recurrence clamps month ends and leap years and honors weekly intervals and occurrence limits", () => {
  expect(occurrenceDays("2028-01-31", monthly, "2028-02-01", "2028-03-31")).toEqual(["2028-02-29", "2028-03-31"]);
  expect(occurrenceDays("2028-02-29", { ...monthly, frequency: "yearly" }, "2029-02-01", "2029-03-01")).toEqual(["2029-02-28"]);
  expect(occurrenceDays("2026-11-04", { ...monthly, frequency: "weekly", daysOfWeek: [1, 5], interval: 2, occurrenceCount: 3 },
    "2026-11-01", "2026-11-30")).toEqual(["2026-11-06", "2026-11-16", "2026-11-20"]);
  expect(occurrenceDays("2026-11-01", { ...monthly, frequency: "daily" }, "2026-11-01", "2027-11-01")).toHaveLength(63);
});

test("reminder date input round-trips a local instant and rejects normalized invalid dates", () => {
  const value = "2027-01-10T14:30";
  const saved = localReminderInstant(value);
  expect(saved && reminderInput(saved)).toBe(value);
  expect(localReminderInstant("2027-02-29T09:00")).toBeNull();
  expect(localReminderInstant("2027-01-01T24:00")).toBeNull();
});

test("calendar exposes selected date, view switches, keyboard navigation and today shortcut", () => {
  const choose = vi.fn();
  render(<Calendar selected="2028-02-29" today="2028-02-15" onDay={choose} tasks={[]} workspaces={emptyWorkspaces}
    projectId="" listId="" onProject={vi.fn()} onList={vi.fn()} />);
  const current = screen.getByRole("button", { name: /February 29, 2028/ });
  expect(current).toHaveAttribute("aria-pressed", "true");
  fireEvent.keyDown(current, { key: "ArrowRight" });
  expect(choose).toHaveBeenLastCalledWith("2028-03-01");
  fireEvent.click(screen.getByRole("button", { name: "Week" }));
  expect(screen.getByRole("button", { name: "Week" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Next week" }));
  expect(choose).toHaveBeenLastCalledWith("2028-03-07");
  fireEvent.click(screen.getByRole("button", { name: "Today" }));
  expect(choose).toHaveBeenLastCalledWith("2028-02-15");
});

test("a calendar cell with tasks includes both visible numerals in its accessible name", () => {
  const timestamp = "2028-02-29T00:00:00.000Z";
  render(<Calendar selected="2028-02-29" today="2028-02-29" onDay={vi.fn()} workspaces={emptyWorkspaces}
    projectId="" listId="" onProject={vi.fn()} onList={vi.fn()}
    tasks={[{ id: "dated", title: "Leap day task", notes: null, status: "active", priority: 0, projectId: null,
      listId: null, categoryId: null, order: 0, dueAt: timestamp, completedAt: null, createdAt: timestamp,
      updatedAt: timestamp, deletedAt: null, deletionBatchId: null, revision: 0 }]} />);
  expect(screen.getByRole("button", { name: /29 1 task.*February 29, 2028/ })).toHaveAttribute("aria-current", "date");
});
