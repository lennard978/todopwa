import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { LegacyMigrationController } from "../data/migration-controller";
import type { IndexedDbTaskAdapter } from "./indexeddb-task-adapter";
import { CutoverApp } from "./CutoverApp";
import type { CutoverStateStorage } from "./storage-mode";

const fingerprint = "a".repeat(64);

const preview = {
  fingerprint,
  sourceCount: 2,
  validCount: 1,
  salvageableCount: 0,
  quarantinedCount: 1,
  importableCount: 1,
  issues: [{ sourceIndex: 1, code: "invalid-record" as const, message: "Record quarantined." }],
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

function setup(
  executionStatus: "migrated" | "failed" = "migrated",
  failActiveWrite = false
) {
  const state = new Map<string, string>();
  const stateStorage: CutoverStateStorage = {
    getItem: (key) => state.get(key) ?? null,
    setItem: (key, value) => {
      if (failActiveWrite && JSON.parse(value).phase === "indexeddb-active") {
        throw new DOMException("full", "QuotaExceededError");
      }
      state.set(key, value);
    },
  };
  const previewMock = vi.fn().mockResolvedValue({ status: "preview-ready", preview });
  const executeMock = vi.fn().mockResolvedValue(
    executionStatus === "migrated"
      ? { status: "executed", migration: { status: "migrated", summary: { importedCount: 1 } }, recovery }
      : { status: "executed", migration: { status: "failed", error: new Error("quota"), fingerprint }, recovery: { ...recovery, committed: false } }
  );
  const controller = {
    preview: previewMock,
    confirmAndExecute: executeMock,
  } as unknown as LegacyMigrationController;
  const adapter = {
    observe: vi.fn(() => vi.fn()),
    create: vi.fn(),
    toggle: vi.fn(),
    delete: vi.fn(),
    clear: vi.fn(),
  } as unknown as IndexedDbTaskAdapter;
  const verifyActivation = vi.fn().mockResolvedValue({ valid: true, message: "ok" });
  const source = '[{"id":"legacy","checked":false,"title":"Legacy"}]';
  render(
    <CutoverApp
      controller={controller}
      adapter={adapter}
      legacySource={() => source}
      stateStorage={stateStorage}
      verifyActivation={verifyActivation}
    />
  );
  return { previewMock, executeMock, source, verifyActivation };
}

describe("development cutover interface", () => {
  it("does not preview or migrate automatically", async () => {
    const { previewMock, executeMock } = setup();
    await waitFor(() => expect(screen.getByText(/Storage mode:/)).toHaveTextContent("legacy"));
    expect(previewMock).not.toHaveBeenCalled();
    expect(executeMock).not.toHaveBeenCalled();
  });

  it("previews warnings and can cancel without execution", async () => {
    const { executeMock, source } = setup();
    await waitFor(() => expect(screen.getByText(/Storage mode:/)).toHaveTextContent("legacy"));
    fireEvent.click(screen.getByRole("button", { name: "Preview migration" }));
    expect(await screen.findByRole("heading", { name: "Migration preview" })).toBeInTheDocument();
    expect(screen.getByText("Record quarantined.")).toBeInTheDocument();
    expect(screen.getByText(source)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText(/Storage mode:/)).toHaveTextContent("legacy");
    expect(executeMock).not.toHaveBeenCalled();
  });

  it("requires a second explicit activation after verified migration", async () => {
    const { executeMock } = setup();
    await waitFor(() => expect(screen.getByText(/Storage mode:/)).toHaveTextContent("legacy"));
    fireEvent.click(screen.getByRole("button", { name: "Preview migration" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm migration" }));
    expect(await screen.findByRole("heading", { name: "Migration verified" })).toBeInTheDocument();
    expect(executeMock).toHaveBeenCalledWith({ confirmed: true, previewFingerprint: fingerprint });
    fireEvent.click(screen.getByRole("button", { name: /Make IndexedDB authoritative/ }));
    expect(await screen.findByRole("heading", { name: "IndexedDB checklist" })).toBeInTheDocument();
  });

  it("keeps legacy authoritative after migration failure", async () => {
    setup("failed");
    await waitFor(() => expect(screen.getByText(/Storage mode:/)).toHaveTextContent("legacy"));
    fireEvent.click(screen.getByRole("button", { name: "Preview migration" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm migration" }));
    expect(await screen.findByRole("heading", { name: "Recovery review required" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Storage mode:/)).toHaveTextContent("recovery-required"));
  });

  it("never reports activation success when active metadata cannot be persisted", async () => {
    setup("migrated", true);
    await waitFor(() => expect(screen.getByText(/Storage mode:/)).toHaveTextContent("legacy"));
    fireEvent.click(screen.getByRole("button", { name: "Preview migration" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm migration" }));
    fireEvent.click(await screen.findByRole("button", { name: /Make IndexedDB authoritative/ }));
    expect(await screen.findByRole("heading", { name: "Recovery review required" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "IndexedDB checklist" })).not.toBeInTheDocument();
  });
});
