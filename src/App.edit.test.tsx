import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { CUTOVER_STATE_KEY } from "./cutover/storage-mode";
import type { ProductionStorageRuntime } from "./production-storage";

const tasks = [{ id: "first", title: "First task", checked: true }, { id: "second", title: "Second task", checked: false }];
const raw = JSON.stringify(tasks);
const metadata = JSON.stringify({ version: 1, phase: "indexeddb-active", fingerprint: "a".repeat(64), activationVerified: true, message: null });
const titleInput = () => screen.getByRole("textbox", { name: "Task title" });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
const draft = (value: string) => fireEvent.change(titleInput(), { target: { value } });
const open = () => {
  const trigger = screen.getByRole("button", { name: "Edit First task" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("items", raw);
  window.location.hash = "#/today";
});
afterEach(() => vi.restoreAllMocks());

test("opens with focus and cancels without writing", () => {
  const write = vi.spyOn(Storage.prototype, "setItem");
  render(<App />);
  const trigger = open();
  expect(screen.getByRole("dialog", { name: "Edit task" })).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Description" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add task with details" })).not.toBeInTheDocument();
  expect(titleInput()).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(trigger).toHaveFocus();
  expect(write).not.toHaveBeenCalled();
});

test("detailed creation retains the quick-add draft, rolls through failure, and submits only unique selections", async () => {
  localStorage.setItem(CUTOVER_STATE_KEY, metadata);
  const createDetailed = vi.fn().mockRejectedValueOnce(new Error("write failed")).mockResolvedValueOnce(undefined);
  const runtime = {
    stateStorage: localStorage,
    verifyActivation: vi.fn().mockResolvedValue({ valid: true }),
    adapter: { createDetailed, observe: vi.fn((publish) => { publish([]); return () => undefined; }) },
  } as unknown as ProductionStorageRuntime;
  render(<App runtime={runtime} />);
  const quickAdd = await screen.findByRole("textbox", { name: "Add a task" });
  fireEvent.change(quickAdd, { target: { value: "Quick draft" } });
  const openCreator = screen.getByRole("button", { name: "Add task with details" });
  openCreator.focus();
  fireEvent.click(openCreator);
  expect(titleInput()).toHaveFocus();
  expect(titleInput()).toHaveValue("Quick draft");
  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Résumé\nSecond line" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Priority" }), { target: { value: "3" } });
  fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2028-02-29" } });
  const tag = screen.getByRole("textbox", { name: "New tag name" });
  fireEvent.change(tag, { target: { value: "Café" } });
  fireEvent.keyDown(tag, { key: "Enter" });
  fireEvent.change(tag, { target: { value: "CAFE\u0301" } });
  fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
  expect(screen.getByText("That tag is already assigned.")).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Remove tag Café" })).toHaveLength(1);
  const create = screen.getByRole("button", { name: "Create task" });
  fireEvent.click(create);
  expect(await screen.findByRole("alert")).toHaveTextContent("could not be created");
  expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("Résumé\nSecond line");
  expect(quickAdd).toHaveValue("Quick draft");
  fireEvent.click(create);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(createDetailed).toHaveBeenCalledTimes(2);
  expect(createDetailed).toHaveBeenLastCalledWith("Quick draft", {
    notes: "Résumé\nSecond line", priority: 3, dueDate: "2028-02-29", tags: [{ id: null, name: "Café" }],
  });
  expect(openCreator).toHaveFocus();
  expect(quickAdd).toHaveValue("");
  expect(localStorage.getItem("items")).toBe(raw);
});

test("a detailed draft cannot write after authority changes, and discarding keeps legacy bytes intact", async () => {
  localStorage.setItem(CUTOVER_STATE_KEY, metadata);
  const createDetailed = vi.fn();
  const runtime = {
    stateStorage: localStorage,
    verifyActivation: vi.fn().mockResolvedValue({ valid: true }),
    adapter: { createDetailed, observe: vi.fn((publish) => { publish([]); return () => undefined; }) },
  } as unknown as ProductionStorageRuntime;
  render(<App runtime={runtime} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add task with details" }));
  draft("Unsaved task");
  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Keep my notes" } });
  localStorage.setItem(CUTOVER_STATE_KEY, "{changed");
  fireEvent.click(screen.getByRole("button", { name: "Create task" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Storage mode changed");
  expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("Keep my notes");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(createDetailed).not.toHaveBeenCalled();
  expect(localStorage.getItem("items")).toBe(raw);
});

test("unchanged save performs no write", async () => {
  const write = vi.spyOn(Storage.prototype, "setItem");
  render(<App />);
  open();
  await act(async () => save());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(write).not.toHaveBeenCalled();
});

test.each(["   ", "a".repeat(501)])("rejects an invalid draft without writing", (value) => {
  const write = vi.spyOn(Storage.prototype, "setItem");
  render(<App />);
  open();
  draft(value);
  save();
  expect(screen.getByRole("alert")).toBeInTheDocument();
  expect(write).not.toHaveBeenCalled();
});

test("legacy edit retries after a quota failure and preserves order, completion, and other tasks", async () => {
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("Quota"); });
  render(<App />);
  open();
  draft("  日本語 <b>标题</b>  ");
  await act(async () => save());
  expect(titleInput()).toHaveValue("  日本語 <b>标题</b>  ");
  expect(screen.getByRole("alert")).toHaveTextContent("could not be saved");
  expect(localStorage.getItem("items")).toBe(raw);
  await act(async () => save());
  expect(write).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem("items")).toBe(JSON.stringify([{ ...tasks[0], title: "日本語 <b>标题</b>" }, tasks[1]]));
  expect(screen.getByRole("checkbox", { name: "日本語 <b>标题</b>" })).toBeChecked();
});

test("legacy conflict retains the draft until explicit review and retry", async () => {
  render(<App />);
  open();
  draft("My draft");
  localStorage.setItem("items", JSON.stringify([{ ...tasks[0], title: "Newer title" }, tasks[1]]));
  await act(async () => save());
  expect(screen.getByRole("alert")).toHaveTextContent("changed in another tab");
  expect(titleInput()).toHaveValue("My draft");
  fireEvent.click(screen.getByRole("button", { name: "Review latest version" }));
  expect(await screen.findByText(/Current title: Newer title/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled());
  await act(async () => save());
  expect(screen.getByRole("checkbox", { name: "My draft" })).toBeChecked();
});

test("legacy editor cannot recreate a removed task or write after authority changes", async () => {
  render(<App />);
  open();
  draft("My draft");
  localStorage.setItem("items", JSON.stringify([tasks[1]]));
  await act(async () => save());
  expect(screen.getByRole("alert")).toHaveTextContent("no longer available");
  localStorage.setItem(CUTOVER_STATE_KEY, metadata);
  await act(async () => save());
  expect(screen.getByRole("alert")).toHaveTextContent("Storage mode changed");
  expect(localStorage.getItem("items")).toBe(JSON.stringify([tasks[1]]));
});

test("IndexedDB editor holds the captured revision and guards a pending write", async () => {
  localStorage.setItem(CUTOVER_STATE_KEY, metadata);
  let resolve!: () => void;
  const pending = new Promise<undefined>((done) => { resolve = () => done(undefined); });
  const rename = vi.fn(() => pending);
  const current = { id: "first", title: "First task", status: "completed", revision: 7 };
  const runtime = {
    stateStorage: localStorage,
    verifyActivation: vi.fn().mockResolvedValue({ valid: true }),
    adapter: { rename, observe: vi.fn((publish) => { publish([current]); return () => undefined; }) },
  } as unknown as ProductionStorageRuntime;
  render(<App runtime={runtime} />);
  await screen.findByRole("button", { name: "Edit First task" });
  open();
  draft("Indexed title");
  save();
  save();
  await waitFor(() => expect(rename).toHaveBeenCalledExactlyOnceWith("first", 7, "Indexed title"));
  expect(screen.getByText("Working…")).toBeInTheDocument();
  expect(screen.queryByText("Updated Indexed title")).not.toBeInTheDocument();
  await act(async () => resolve());
  expect(screen.getByText("Updated Indexed title")).toBeInTheDocument();
  expect(localStorage.getItem("items")).toBe(raw);
});

test.each([
  ["conflict", "changed in another tab"],
  ["not-found", "no longer available"],
])("IndexedDB %s leaves the draft available without success feedback", async (code, message) => {
  localStorage.setItem(CUTOVER_STATE_KEY, metadata);
  const rename = vi.fn().mockRejectedValue({ code });
  const runtime = {
    stateStorage: localStorage,
    verifyActivation: vi.fn().mockResolvedValue({ valid: true }),
    adapter: { rename, observe: vi.fn((publish) => { publish([{ id: "first", title: "First task", status: "completed", revision: 7 }]); return () => undefined; }) },
  } as unknown as ProductionStorageRuntime;
  render(<App runtime={runtime} />);
  await screen.findByRole("button", { name: "Edit First task" });
  open();
  draft("Keep this IndexedDB draft");
  await act(async () => save());
  expect(screen.getByRole("alert")).toHaveTextContent(message);
  expect(titleInput()).toHaveValue("Keep this IndexedDB draft");
  expect(screen.queryByText("Updated Keep this IndexedDB draft")).not.toBeInTheDocument();
  expect(localStorage.getItem("items")).toBe(raw);
});

test("recovery mode has no editing actions", async () => {
  localStorage.setItem(CUTOVER_STATE_KEY, '{"phase":"indexeddb-active"}');
  render(<App />);
  await screen.findByRole("heading", { name: "Storage recovery required" });
  expect(screen.queryByRole("button", { name: "Edit First task" })).not.toBeInTheDocument();
});

const abandonedMetadata = (phase: "migration-preview" | "migration-confirmation") =>
  JSON.stringify({ version: 1, phase, fingerprint: phase === "migration-preview" ? null : "a".repeat(64), activationVerified: false, message: null });

test.each(["migration-preview", "migration-confirmation"] as const)("startup-restored %s allows a legacy edit without loading migration", async (phase) => {
  const bytes = abandonedMetadata(phase);
  localStorage.setItem(CUTOVER_STATE_KEY, bytes);
  const loadRuntime = vi.fn();
  const { unmount } = render(<App loadRuntime={loadRuntime} />);
  await screen.findByRole("button", { name: "Edit First task" });
  open();
  draft("Restored title");
  await act(async () => save());
  expect(localStorage.getItem("items")).toBe(JSON.stringify([{ ...tasks[0], title: "Restored title" }, tasks[1]]));
  expect(localStorage.getItem(CUTOVER_STATE_KEY)).toBe(bytes);
  expect(loadRuntime).not.toHaveBeenCalled();
  unmount();
  render(<App loadRuntime={loadRuntime} />);
  expect(await screen.findByRole("checkbox", { name: "Restored title" })).toBeChecked();
  expect(loadRuntime).not.toHaveBeenCalled();
});

test.each(["migration-execution", "migration-verification", "malformed", "inaccessible"])("an editor restored from preview rejects subsequent %s authority", async (state) => {
  localStorage.setItem(CUTOVER_STATE_KEY, abandonedMetadata("migration-preview"));
  render(<App />);
  await screen.findByRole("button", { name: "Edit First task" });
  open();
  draft("Unwritten draft");
  localStorage.setItem(CUTOVER_STATE_KEY, state === "malformed" ? "{" : JSON.stringify({ ...JSON.parse(metadata), phase: state, activationVerified: false }));
  if (state === "inaccessible") vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => { throw new Error("Unavailable"); });
  const write = vi.spyOn(Storage.prototype, "setItem");
  await act(async () => save());
  expect(screen.getByRole("alert")).toBeInTheDocument();
  expect(titleInput()).toHaveValue("Unwritten draft");
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByText("Updated Unwritten draft")).not.toBeInTheDocument();
});

test("IndexedDB edit verifies current evidence before writing", async () => {
  localStorage.setItem(CUTOVER_STATE_KEY, metadata);
  const rename = vi.fn();
  const verifyActivation = vi.fn().mockResolvedValueOnce({ valid: true }).mockResolvedValue({ valid: false, message: "Evidence removed" });
  const runtime = {
    stateStorage: localStorage,
    verifyActivation,
    adapter: { rename, observe: vi.fn((publish) => { publish([{ id: "first", title: "First task", status: "completed", revision: 7 }]); return () => undefined; }) },
  } as unknown as ProductionStorageRuntime;
  render(<App runtime={runtime} />);
  await screen.findByRole("button", { name: "Edit First task" });
  open();
  draft("Unwritten IndexedDB draft");
  await act(async () => save());
  expect(rename).not.toHaveBeenCalled();
  expect(titleInput()).toHaveValue("Unwritten IndexedDB draft");
  expect(screen.getByRole("alert")).toHaveTextContent("Storage mode changed");
  expect(screen.queryByText("Updated Unwritten IndexedDB draft")).not.toBeInTheDocument();
});
