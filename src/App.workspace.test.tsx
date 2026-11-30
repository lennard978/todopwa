import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { TaskEditor } from "./components/TaskEditor";
import { emptyDetails } from "./task-details";
import { STORAGE_AUTHORITY_LOCK } from "./cutover/authority-coordinator";
import { CUTOVER_STATE_KEY } from "./cutover/storage-mode";
import type { ProductionStorageRuntime } from "./production-storage";

const metadata = JSON.stringify({ version: 1, phase: "indexeddb-active", fingerprint: "a".repeat(64), activationVerified: true, message: null });

beforeEach(() => localStorage.clear());

test("legacy Projects explains the upgrade without loading storage or presenting workspace writes", () => {
  location.hash = "#/projects";
  const loadRuntime = vi.fn();
  render(<App loadRuntime={loadRuntime} />);
  expect(screen.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  expect(screen.getByRole("button", { name: "Preview storage upgrade" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Create project" })).not.toBeInTheDocument();
  expect(loadRuntime).not.toHaveBeenCalled();
});

test("a missing workspace gives a recovery link and never shows task editing", async () => {
  location.hash = "#/projects/list/missing";
  localStorage.setItem(CUTOVER_STATE_KEY, metadata);
  const runtime = {
    stateStorage: localStorage, verifyActivation: vi.fn().mockResolvedValue({ valid: true }),
    adapter: { observe: vi.fn((_tasks, _error, _tags, _children, publish) => {
      publish({ projects: [], lists: [], categories: [] });
      return () => undefined;
    }) },
  } as unknown as ProductionStorageRuntime;
  render(<App runtime={runtime} />);
  expect(await screen.findByRole("link", { name: "Back to Projects" })).toHaveAttribute("href", "#/projects");
  expect(screen.queryByRole("textbox", { name: "Add a task" })).not.toBeInTheDocument();
});

test("workspace write contention retains the draft and prevents saving through another tab's lock", async () => {
  location.hash = "#/projects";
  localStorage.setItem(CUTOVER_STATE_KEY, metadata);
  const write = vi.fn();
  const runtime = {
    stateStorage: localStorage, verifyActivation: vi.fn().mockResolvedValue({ valid: true }),
    adapter: { workspace: write, observe: vi.fn(() => () => undefined) },
  } as unknown as ProductionStorageRuntime;
  render(<App runtime={runtime} />);
  fireEvent.click(await screen.findByRole("button", { name: "Create project" }));
  const name = screen.getByRole("textbox", { name: "Name" });
  fireEvent.change(name, { target: { value: "Keep my draft" } });
  let release!: () => void;
  const held = navigator.locks.request(STORAGE_AUTHORITY_LOCK, {}, () => new Promise<void>((resolve) => { release = resolve; }));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Save project" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("busy in another tab");
    expect(name).toHaveValue("Keep my draft");
    expect(write).not.toHaveBeenCalled();
  } finally { release(); await held; }
});

test("reviewing a stale task adopts a concurrent move when the destination draft was untouched", async () => {
  const list = { id: "destination", name: "New list", projectId: null, color: null, order: 1000,
    revision: 0, deletedAt: null, deletionBatchId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
  const onSave = vi.fn().mockResolvedValueOnce({ ok: false, message: "Task changed", conflict: true }).mockResolvedValueOnce({ ok: true });
  render(<TaskEditor title="Task" completed={false} creating={false} details={emptyDetails} availableTags={[]}
    assignment={{ listId: null, categoryId: null }} workspaces={{ projects: [], lists: [list], categories: [] }}
    subtaskItems={undefined} onSubtask={vi.fn()} unavailable={false} onSave={onSave}
    onReview={vi.fn().mockResolvedValue({ ok: true, assignment: { listId: list.id, categoryId: null } })} onClose={vi.fn()} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Task title" }), { target: { value: "Title draft" } });
  const save = screen.getByRole("button", { name: "Save changes" });
  fireEvent.click(save);
  fireEvent.click(await screen.findByRole("button", { name: "Review latest version" }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Destination" })).toHaveValue(list.id));
  fireEvent.click(save);
  await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("Title draft", emptyDetails, { listId: list.id, categoryId: null }));
});
