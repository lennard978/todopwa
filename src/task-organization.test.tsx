import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { SubtaskEditor } from "./components/Subtasks";
import { emptyDetails } from "./task-details";
import { emptyFilters, indexTasks, organizeTasks, SORT_KEY } from "./task-organization";
import type { Subtask } from "./data/models";

test("search folds Unicode case across title, description, tag and subtask and intersects filter categories", () => {
  const items = [{ id: "a", title: "CAFÉ", checked: false }, { id: "b", title: "Beta", checked: true }];
  const details = new Map([
    ["a", { ...emptyDetails, notes: "Résumé Paris", priority: 4 as const, dueDate: "2026-04-01", tags: [{ id: "t", name: "ＦＯＣＵＳ" }] }],
    ["b", { ...emptyDetails }],
  ]);
  const subtasks = new Map([["a", [{ id: "s", taskId: "a", title: "東京", checked: false } as Subtask]]]);
  const index = indexTasks(items, details, [], subtasks);
  const resolve = (query: string, filters = emptyFilters) => organizeTasks(index, query, filters, "manual", "2026-04-02");
  expect(resolve("  cafe\u0301 résumé FOCUS 東京 ")).toEqual([items[0]]);
  const filters = { ...emptyFilters, status: "active", priority: "4", due: "overdue", tags: ["missing", "t"], subtasks: "incomplete" };
  expect(resolve("", filters)).toEqual([items[0]]);
  expect(resolve("", { ...filters, status: "completed" })).toEqual([]);
  expect(resolve("", { ...emptyFilters, untagged: true })).toEqual([items[1]]);
});

test("sorts urgent first and undated last while retaining manual order on ties", () => {
  const items = [{ id: "a", title: "Zulu", checked: false }, { id: "b", title: "Alpha", checked: false }, { id: "c", title: "Beta", checked: false }];
  const details = new Map([
    ["a", { ...emptyDetails, priority: 3 as const }],
    ["b", { ...emptyDetails, priority: 4 as const, dueDate: "2028-02-29" }],
    ["c", { ...emptyDetails, priority: 4 as const, dueDate: "2027-12-31" }],
  ]);
  const index = indexTasks(items, details, [], new Map());
  const sorted = (sort: "due" | "priority" | "manual") => organizeTasks(index, "", emptyFilters, sort, "2027-01-01").map(({ id }) => id);
  expect(sorted("due")).toEqual(["c", "b", "a"]);
  expect(sorted("priority")).toEqual(["b", "c", "a"]);
  expect(sorted("manual")).toEqual(["a", "b", "c"]);
});

test("legacy search, reset and supported sorts preserve stored order until an explicit move", async () => {
  localStorage.clear();
  location.hash = "#/today";
  const items = [{ id: "a", title: "Zulu", checked: false }, { id: "b", title: "Alpha", checked: true }];
  localStorage.setItem("items", JSON.stringify(items));
  const loadRuntime = vi.fn();
  const view = render(<App loadRuntime={loadRuntime} />);
  expect(screen.queryByLabelText("Priority filter")).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search tasks" }), { target: { value: "  ALPHA " } });
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Move Alpha up" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  fireEvent.click(screen.getByText("Filters"));
  fireEvent.change(screen.getByRole("combobox", { name: "Status" }), { target: { value: "active" } });
  expect(screen.queryByRole("checkbox", { name: "Alpha" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Clear all filters" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Sort tasks" }), { target: { value: "title" } });
  expect(localStorage.getItem(SORT_KEY)).toBe("title");
  expect(localStorage.getItem("items")).toBe(JSON.stringify(items));
  fireEvent.change(screen.getByRole("combobox", { name: "Sort tasks" }), { target: { value: "manual" } });
  const move = screen.getByRole("button", { name: "Move Alpha up" });
  move.focus();
  fireEvent.click(move);
  await waitFor(() => expect(localStorage.getItem("items")).toBe(JSON.stringify([...items].reverse())));
  expect(move).toHaveFocus();
  expect(move).toHaveAttribute("aria-disabled", "true");
  view.unmount();
  render(<App loadRuntime={loadRuntime} />);
  expect(screen.getByRole("button", { name: "Move Alpha up" })).toHaveAttribute("aria-disabled", "true");
  expect(loadRuntime).not.toHaveBeenCalled();
});

test("subtask progress stays separate from the parent and a failed edit retains its draft", async () => {
  const item = { id: "child", taskId: "parent", title: "Original", checked: true } as Subtask;
  const onAction = vi.fn().mockResolvedValueOnce("The list changed.").mockResolvedValueOnce(null);
  render(<SubtaskEditor items={[item]} disabled={false} onAction={onAction} onDraft={vi.fn()} onPending={vi.fn()} />);
  fireEvent.click(screen.getByText("Manage subtasks"));
  expect(screen.getByRole("progressbar", { name: "1 of 1 subtasks completed" })).toHaveValue(1);
  expect(screen.getByText(/parent completion is separate/i)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Edit subtask Original" }));
  const input = screen.getByRole("textbox", { name: "Edit subtask title" });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: "Retained draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Save subtask" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The list changed.");
  expect(input).toHaveValue("Retained draft");
  fireEvent.click(screen.getByRole("button", { name: "Save subtask" }));
  expect(await screen.findByText("Subtask updated.")).toBeVisible();
  expect(onAction).toHaveBeenLastCalledWith({ type: "edit", item, title: "Retained draft" });
  expect(screen.getByRole("textbox", { name: "New subtask title" })).toHaveFocus();
});
