import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { CUTOVER_STATE_KEY } from "./cutover/storage-mode";
import type { TaskListener } from "./cutover/indexeddb-task-adapter";
import type { ProductionStorageRuntime } from "./production-storage";
import { THEME_STORAGE_KEY } from "./theme";
import { emptyWorkspaces } from "./workspaces";

interface MediaHarness {
  matches: boolean;
  listener: ((event: MediaQueryListEvent) => void) | null;
}

const installMatchMedia = (harness: MediaHarness): void => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((media: string) => ({
      media,
      get matches() { return harness.matches; },
      onchange: null,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => { harness.listener = listener; },
      removeEventListener: () => { harness.listener = null; },
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
};

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = "#/today";
});

afterEach(() => vi.restoreAllMocks());

test("persists an explicit theme without touching task storage", () => {
  installMatchMedia({ matches: false, listener: null });
  render(<App />);
  fireEvent.change(screen.getByRole("combobox", { name: "Theme" }), { target: { value: "dark" } });

  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  expect(window.localStorage.getItem("items")).toBeNull();
});

test("system theme responds to operating-system changes", () => {
  const harness: MediaHarness = { matches: false, listener: null };
  installMatchMedia(harness);
  render(<App />);
  expect(document.documentElement).toHaveAttribute("data-theme", "light");

  harness.matches = true;
  act(() => harness.listener?.({ matches: true } as MediaQueryListEvent));
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
});

test("hash navigation renders Settings and its active state", async () => {
  render(<App />);
  act(() => {
    window.location.hash = "#/settings";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

  expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "Backup and restore" })).toBeVisible();
  expect(document.title).toBe("TODOPWA · Settings");
  expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Review the optional storage upgrade" })).toHaveAttribute("href", "#/today");
});

test("mobile overflow navigation is keyboard-accessible", () => {
  render(<App />);
  const more = screen.getByRole("button", { name: "More" });
  fireEvent.click(more);
  expect(more).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("navigation", { name: "More navigation" })).toBeInTheDocument();
});

test("mobile overflow returns keyboard focus on Escape and moves focus to content after navigation", async () => {
  render(<App />);
  const more = screen.getByRole("button", { name: "More" });
  fireEvent.click(more);
  const navigation = screen.getByRole("navigation", { name: "More navigation" });
  fireEvent.keyDown(navigation, { key: "Escape" });
  expect(more).toHaveFocus();
  expect(more).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(more);
  fireEvent.click(within(screen.getByRole("navigation", { name: "More navigation" })).getByRole("link", { name: "Calendar" }));
  expect(await screen.findByRole("heading", { name: "Calendar", level: 1 })).toBeVisible();
  expect(screen.getByRole("main")).toHaveFocus();
  expect(more).toHaveAttribute("aria-expanded", "false");
});

test("Escape closes global search from a populated field and restores focus", () => {
  render(<App />);
  const opener = screen.getByRole("button", { name: "Global search" });
  opener.focus();
  fireEvent.click(opener);
  const search = screen.getByRole("searchbox", { name: "Search tasks and workspaces" });
  fireEvent.change(search, { target: { value: "missing" } });
  expect(screen.getByText(/No matches/)).toBeVisible();
  fireEvent.keyDown(search, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Global search" })).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

test("legacy Calendar offers an explicit upgrade without initializing IndexedDB", () => {
  window.location.hash = "#/calendar";
  const loadRuntime = vi.fn();
  render(<App loadRuntime={loadRuntime} />);
  expect(screen.getByRole("heading", { level: 1, name: "Calendar" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Preview storage upgrade" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Task calendar" })).not.toBeInTheDocument();
  expect(loadRuntime).not.toHaveBeenCalled();
});

test("empty task storage presents a useful empty state without migration", () => {
  render(<App />);
  expect(screen.getByRole("heading", { name: "Your day is clear" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Preview storage upgrade" })).toBeInTheDocument();
  expect(window.localStorage.getItem("items")).toBeNull();
});

test("a rejected legacy clear preserves the list and announces only the failure", () => {
  window.localStorage.setItem("items", JSON.stringify([{ id: "one", checked: false, title: "Keep this task" }]));
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Quota exceeded"); });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: /clear list/i }));
  expect(screen.getByRole("checkbox", { name: "Keep this task" })).not.toBeChecked();
  expect(screen.getByText("1 item left")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(/could not be saved/i);
  expect(screen.queryByText("Cleared all tasks")).not.toBeInTheDocument();
});

test.each([true, false])("IndexedDB clear reports its settled result only (success: %s)", async (success) => {
  let settle!: () => void;
  const pending = new Promise<undefined>((resolve, reject) => {
    settle = () => { if (success) resolve(undefined); else reject(new Error("Write rejected")); };
  });
  const clear = vi.fn(() => pending);
  const storage = window.localStorage;
  storage.setItem(CUTOVER_STATE_KEY, JSON.stringify({ version: 1, phase: "indexeddb-active", fingerprint: "a".repeat(64), message: null, activationVerified: true }));
  const runtime = {
    stateStorage: storage,
    verifyActivation: vi.fn().mockResolvedValue({ valid: true }),
    adapter: { clear, observe: vi.fn((publish) => { publish([{ id: "one", title: "Stored task", status: "active" }]); return () => undefined; }) },
  } as unknown as ProductionStorageRuntime;
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  render(<App runtime={runtime} />);
  const button = await screen.findByRole("button", { name: /clear list/i });
  fireEvent.click(button);
  expect(clear).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(confirm).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(clear).toHaveBeenCalledTimes(1));
  expect(screen.queryByText("Cleared all tasks in Today")).not.toBeInTheDocument();
  await act(async () => settle());
  if (success) expect(screen.getAllByText("Cleared all tasks in Today")).toHaveLength(1);
  else {
    expect(screen.queryByText("Cleared all tasks in Today")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Tasks could not be cleared");
    expect(screen.getByText("1 item left")).toBeInTheDocument();
  }
});

test("a rejected legacy addition stays available to retry and is only saved once", async () => {
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("Quota exceeded"); });
  const { unmount } = render(<App />);
  const input = screen.getByRole("textbox", { name: "Add a task" });
  const add = screen.getByRole("button", { name: "Add task" });
  fireEvent.change(input, { target: { value: "Retry this draft" } });
  fireEvent.click(add);
  expect(await screen.findByText("Retry this draft")).toBeInTheDocument();
  expect(input).toHaveValue("Retry this draft");
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByText("Added Retry this draft")).not.toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(/could not be saved/i);
  expect(localStorage.getItem("items")).toBeNull();
  fireEvent.click(add);
  expect(write).toHaveBeenCalledTimes(2);
  expect(screen.getByText("1 item left")).toBeInTheDocument();
  expect(screen.getByText("Added Retry this draft")).toBeInTheDocument();
  unmount();
  render(<App />);
  expect(screen.getAllByRole("checkbox", { name: "Retry this draft" })).toHaveLength(1);
});

test.each([
  ["create", "active", "Task could not be added"],
  ["toggle", "active", "Task status could not be saved"],
  ["toggle", "completed", "Task status could not be saved"],
  ["delete", "active", "Task could not be deleted"],
  ["delete", "active", "This task changed in another tab"],
] as const)("IndexedDB %s rejection preserves the %s state (%s)", async (operation, status, message) => {
  let rejectWrite!: (reason: unknown) => void;
  const write = vi.fn(() => new Promise<never>((_resolve, reject) => { rejectWrite = reject; }));
  localStorage.setItem(CUTOVER_STATE_KEY, JSON.stringify({ version: 1, phase: "indexeddb-active", fingerprint: "a".repeat(64), message: null, activationVerified: true }));
  const runtime = {
    stateStorage: localStorage,
    verifyActivation: vi.fn().mockResolvedValue({ valid: true }),
    adapter: { [operation]: write, observe: vi.fn((publish) => { publish([{ id: "one", title: "Stored task", status }]); return () => undefined; }) },
  } as unknown as ProductionStorageRuntime;
  render(<App runtime={runtime} />);
  const task = await screen.findByRole("checkbox", { name: "Stored task" });
  const input = screen.getByRole("textbox", { name: "Add a task" });
  if (operation === "create") {
    fireEvent.change(input, { target: { value: "Unsaved IndexedDB task" } });
    fireEvent.click(screen.getByRole("button", { name: "Add task" }));
  } else fireEvent.click(operation === "toggle" ? task : screen.getByRole("button", { name: "Delete Stored task" }));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  const announcement = /^(Added Unsaved|Completed Stored|Reopened Stored|Deleted Stored)/;
  expect(screen.queryByText(announcement)).not.toBeInTheDocument();
  await act(async () => rejectWrite(message.startsWith("This task") ? { code: "conflict" } : new Error("Rejected write")));
  expect(screen.getByRole("alert")).toHaveTextContent(message);
  expect(screen.queryByText(announcement)).not.toBeInTheDocument();
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  if (status === "completed") expect(task).toBeChecked();
  else expect(task).not.toBeChecked();
  expect(screen.getByText(status === "completed" ? "0 items left" : "1 item left")).toBeInTheDocument();
  if (operation === "create") expect(input).toHaveValue("Unsaved IndexedDB task");
});

test("legacy Insights shows only current status and never loads the IndexedDB runtime", async () => {
  window.location.hash = "#/insights";
  window.localStorage.setItem("items", JSON.stringify([{ id: "done", title: "Saved task", checked: true }]));
  const loadRuntime = vi.fn();
  render(<App loadRuntime={loadRuntime} />);
  expect(await screen.findByRole("heading", { name: "Current task overview" })).toBeVisible();
  expect(screen.getByText("100%")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Completion trend" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Insights" })).toHaveAttribute("aria-current", "page");
  expect(loadRuntime).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Todo Make space for progress" })).toHaveAttribute("href", "#/dashboard");
});

test("Insights stays reactive to authoritative snapshots without remote data requests", async () => {
  window.location.hash = "#/insights";
  const storage = window.localStorage;
  storage.setItem(CUTOVER_STATE_KEY, JSON.stringify({ version: 1, phase: "indexeddb-active",
    fingerprint: "a".repeat(64), message: null, activationVerified: true }));
  const now = new Date().toISOString();
  const entry = { id: "stored", title: "Stored task", status: "active", priority: 0, order: 0, revision: 0,
    notes: null, projectId: null, listId: null, categoryId: null, createdAt: now, updatedAt: now, dueAt: null,
    completedAt: null, deletedAt: null, deletionBatchId: null } as const;
  let publish: TaskListener = () => undefined;
  const runtime = {
    stateStorage: storage,
    verifyActivation: vi.fn().mockResolvedValue({ valid: true }),
    adapter: { observe: vi.fn((next, _error, tags, subtasks, workspaces) => {
      publish = next;
      next([entry]);
      tags({ tags: [], links: [] });
      subtasks([]);
      workspaces(emptyWorkspaces);
      return () => undefined;
    }) },
  } as unknown as ProductionStorageRuntime;
  const fetchSpy = vi.spyOn(window, "fetch").mockRejectedValue(new Error("Offline"));
  render(<App runtime={runtime} />);
  expect(await screen.findByText("0%")).toBeVisible();
  act(() => publish([{ ...entry, status: "completed", completedAt: now }]));
  expect(screen.getByText("100%")).toBeVisible();
  act(() => publish([entry]));
  expect(screen.getByText("0%")).toBeVisible();
  expect(fetchSpy).not.toHaveBeenCalled();
});
