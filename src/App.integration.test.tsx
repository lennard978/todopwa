import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { IndexedDbTaskAdapter, TaskListener } from "./cutover/indexeddb-task-adapter";
import { CUTOVER_STATE_KEY } from "./cutover/storage-mode";
import { holdStorageAuthority, STORAGE_AUTHORITY_LOCK } from "./cutover/authority-coordinator";
import type { Task as IndexedTask } from "./data/models";
import type { LegacyMigrationController } from "./data/migration-controller";
import type { ProductionStorageRuntime } from "./production-storage";
import { isUpdateBlocked, setUpdateReady } from "./serviceWorkerUpdateGuard";
import App from "./App";

test("announces a waiting update without interrupting a task draft", async () => {
  render(<App />);
  const input = await screen.findByRole("textbox", { name: "Add a task" });
  fireEvent.change(input, { target: { value: "Unsaved draft" } });
  try {
    act(() => setUpdateReady(true));
    expect(screen.getByText(/close all Todo tabs and app windows/i)).toBeVisible();
    expect(input).toHaveValue("Unsaved draft");
  } finally {
    act(() => setUpdateReady(false));
  }
});

const fingerprint = "a".repeat(64);
const rawLegacy = '[{"id":"legacy-id","checked":false,"title":"Legacy task"}]';
const preview = {
  fingerprint,
  sourceCount: 1,
  validCount: 1,
  salvageableCount: 0,
  quarantinedCount: 0,
  importableCount: 1,
  issues: [],
  collisions: [],
  fatal: false,
  preservation: {
    originalSourceUnchanged: true as const,
    rawSnapshotOnExecution: true as const,
    completedTimestampUnknown: true as const,
    inboxUsesNullListId: true as const,
  },
};
const recovery = {
  committed: true,
  fingerprint,
  batchId: "batch",
  snapshotPreserved: true,
  verificationPreserved: true,
  conflicts: [],
  rollback: { eligible: true, conflicts: [] },
  destructiveRollbackAvailable: false as const,
};
const importedTask: IndexedTask = {
  id: "legacy-id",
  title: "Legacy task",
  notes: null,
  status: "active",
  priority: 0,
  projectId: null,
  listId: null,
  categoryId: null,
  dueAt: null,
  completedAt: null,
  order: 1000,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  revision: 0,
  deletedAt: null,
  deletionBatchId: null,
};

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length(): number { return this.values.size; }
  clear(): void { this.values.clear(); }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string): void { this.values.delete(key); }
  setItem(key: string, value: string): void { this.values.set(key, String(value)); }
}

interface RuntimeHarness {
  runtime: ProductionStorageRuntime;
  previewMock: ReturnType<typeof vi.fn>;
  executeMock: ReturnType<typeof vi.fn>;
  verifyMock: ReturnType<typeof vi.fn>;
  publish(tasks: IndexedTask[]): void;
}

function createRuntime(storage: Storage, stale = false): RuntimeHarness {
  let listener: TaskListener | null = null;
  const previewMock = vi.fn().mockResolvedValue({ status: "preview-ready", preview });
  const executeMock = vi.fn().mockResolvedValue(stale
    ? { status: "preview-stale", previewFingerprint: fingerprint, currentFingerprint: "b".repeat(64) }
    : { status: "executed", migration: { status: "migrated", summary: { importedCount: 1 } }, recovery });
  const verifyMock = vi.fn().mockResolvedValue({ valid: true, message: "verified" });
  const adapter = {
    observe: vi.fn((next: TaskListener) => { listener = next; next([importedTask]); return vi.fn(); }),
    create: vi.fn().mockResolvedValue(importedTask),
    toggle: vi.fn().mockResolvedValue(importedTask),
    delete: vi.fn().mockResolvedValue(importedTask),
    clear: vi.fn().mockResolvedValue(undefined),
  } as unknown as IndexedDbTaskAdapter;
  return {
    runtime: {
      controller: { preview: previewMock, confirmAndExecute: executeMock } as unknown as LegacyMigrationController,
      adapter,
      stateStorage: storage,
      verifyActivation: verifyMock,
    },
    previewMock,
    executeMock,
    verifyMock,
    publish(tasks) { listener?.(tasks); },
  };
}

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
  storage.setItem("items", rawLegacy);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
});

afterEach(() => vi.restoreAllMocks());

it("keeps legacy authoritative until preview, import, and activation are separately confirmed", async () => {
  const harness = createRuntime(storage);
  const { unmount } = render(<App runtime={harness.runtime} />);
  expect(screen.getByRole("checkbox", { name: "Legacy task" })).toBeInTheDocument();
  expect(harness.previewMock).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Preview storage upgrade" }));
  expect(await screen.findByRole("heading", { name: "Migration preview" })).toBeInTheDocument();
  expect(storage.getItem("items")).toBe(rawLegacy);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await navigator.locks.request(STORAGE_AUTHORITY_LOCK, { mode: "exclusive" }, () => undefined);
  expect(screen.getByRole("checkbox", { name: "Legacy task" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Preview storage upgrade" }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm import" }));
  expect(await screen.findByRole("heading", { name: "Migration verified" })).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Add a task" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Activate IndexedDB" }));
  expect(await screen.findByRole("checkbox", { name: "Legacy task" })).toBeInTheDocument();
  expect(storage.getItem("items")).toBe(rawLegacy);

  unmount();
  const reload = createRuntime(storage);
  render(<App runtime={reload.runtime} />);
  expect(await screen.findByRole("checkbox", { name: "Legacy task" })).toBeInTheDocument();
  expect(reload.verifyMock).toHaveBeenCalledWith(fingerprint);
  expect(storage.getItem("items")).toBe(rawLegacy);
});

it("publishes cross-tab IndexedDB changes without touching legacy bytes", async () => {
  const harness = createRuntime(storage);
  render(<App runtime={harness.runtime} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview storage upgrade" }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm import" }));
  fireEvent.click(await screen.findByRole("button", { name: "Activate IndexedDB" }));
  await screen.findByRole("checkbox", { name: "Legacy task" });

  act(() => harness.publish([{ ...importedTask, id: "other-tab", title: "Other tab", revision: 1 }]));
  expect(screen.getByRole("checkbox", { name: "Other tab" })).toBeInTheDocument();
  expect(storage.getItem("items")).toBe(rawLegacy);
});

it("enters recovery when the legacy source changes after preview", async () => {
  const harness = createRuntime(storage, true);
  render(<App runtime={harness.runtime} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview storage upgrade" }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm import" }));
  expect(await screen.findByRole("heading", { name: "Storage recovery required" })).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Add a task" })).not.toBeInTheDocument();
  expect(storage.getItem("items")).toBe(rawLegacy);
});

it.each(['{"phase":"indexeddb-active"}', '{broken'])("blocks editing for malformed authority metadata %s", async (metadata) => {
  storage.setItem(CUTOVER_STATE_KEY, metadata);
  const harness = createRuntime(storage);
  render(<App runtime={harness.runtime} />);
  expect(await screen.findByRole("heading", { name: "Storage recovery required" })).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Add a task" })).not.toBeInTheDocument();
  expect(isUpdateBlocked()).toBe(false);
});

it("blocks service-worker activation while a migration phase is active", async () => {
  const harness = createRuntime(storage);
  render(<App runtime={harness.runtime} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview storage upgrade" }));
  await screen.findByRole("heading", { name: "Migration preview" });
  expect(isUpdateBlocked()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(isUpdateBlocked()).toBe(false));
});

it("loads the migration runtime only after an explicit legacy action", async () => {
  const harness = createRuntime(storage);
  const loadRuntime = vi.fn().mockResolvedValue(harness.runtime);
  render(<App loadRuntime={loadRuntime} />);

  expect(screen.getByRole("checkbox", { name: "Legacy task" })).toBeInTheDocument();
  expect(loadRuntime).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Preview storage upgrade" }));
  expect(await screen.findByRole("heading", { name: "Migration preview" })).toBeInTheDocument();
  expect(loadRuntime).toHaveBeenCalledTimes(1);
});

it("loads and verifies the runtime before restoring IndexedDB-active mode", async () => {
  storage.setItem(CUTOVER_STATE_KEY, JSON.stringify({
    version: 1,
    phase: "indexeddb-active",
    fingerprint,
    message: null,
    activationVerified: true,
  }));
  const harness = createRuntime(storage);
  const loadRuntime = vi.fn().mockResolvedValue(harness.runtime);
  render(<App loadRuntime={loadRuntime} />);

  expect(screen.queryByRole("textbox", { name: "Add a task" })).not.toBeInTheDocument();
  expect(await screen.findByRole("checkbox", { name: "Legacy task" })).toBeInTheDocument();
  expect(loadRuntime).toHaveBeenCalledTimes(1);
  expect(harness.verifyMock).toHaveBeenCalledWith(fingerprint);
});

it("enters non-editable recovery when the migration runtime cannot load", async () => {
  const loadRuntime = vi.fn().mockRejectedValue(new Error("chunk unavailable"));
  render(<App loadRuntime={loadRuntime} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview storage upgrade" }));

  expect(await screen.findByRole("heading", { name: "Storage recovery required" })).toBeInTheDocument();
  expect(screen.getByText(/chunk unavailable/i)).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Add a task" })).not.toBeInTheDocument();
  expect(storage.getItem("items")).toBe(rawLegacy);
});

it("a fresh tab waits for a live preview owner and then restores the unchanged legacy source", async () => {
  const lease = await holdStorageAuthority(navigator.locks);
  if (lease.status !== "completed") throw new Error("Expected a migration owner");
  const bytes = JSON.stringify({ version: 1, phase: "migration-preview", fingerprint: null, activationVerified: false, message: null });
  storage.setItem(CUTOVER_STATE_KEY, bytes);
  const loadRuntime = vi.fn();
  try {
    render(<App loadRuntime={loadRuntime} />);
    expect(await screen.findByText(/Storage is busy in another tab/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit Legacy task" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Add a task" })).not.toBeInTheDocument();
  } finally {
    lease.value();
  }
  expect(await screen.findByRole("button", { name: "Edit Legacy task" })).toBeInTheDocument();
  expect(storage.getItem(CUTOVER_STATE_KEY)).toBe(bytes);
  expect(storage.getItem("items")).toBe(rawLegacy);
  expect(loadRuntime).not.toHaveBeenCalled();
});

it("does not run a legacy task write or migration while another tab holds the lock", async () => {
  const lease = await holdStorageAuthority(navigator.locks);
  if (lease.status !== "completed") throw new Error("Expected a lock owner");
  const harness = createRuntime(storage);
  render(<App runtime={harness.runtime} />);
  try {
    fireEvent.click(screen.getByRole("checkbox", { name: "Legacy task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("busy in another tab");
    expect(screen.getByRole("checkbox", { name: "Legacy task" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Preview storage upgrade" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Storage is busy"));
    expect(harness.previewMock).not.toHaveBeenCalled();
    expect(storage.getItem("items")).toBe(rawLegacy);
    expect(storage.getItem(CUTOVER_STATE_KEY)).toBeNull();
  } finally {
    lease.value();
  }
});

it("preserves read access and exposes no write controls without Web Locks", () => {
  Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
  render(<App />);
  expect(screen.getByRole("status")).toHaveTextContent("read-only");
  expect(screen.getByRole("list", { name: "Saved tasks" })).toHaveTextContent("Legacy task");
  expect(screen.queryByRole("button", { name: "Preview storage upgrade" })).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Add a task" })).not.toBeInTheDocument();
  expect(storage.getItem("items")).toBe(rawLegacy);
});
