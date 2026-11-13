import {
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
} from "react";
import type { Task } from "../data/models";
import type {
  LegacyMigrationController,
  MigrationPreview,
  MigrationRecoveryReport,
} from "../data/migration-controller";
import { StorageError } from "../data/errors";
import { IndexedDbTaskAdapter } from "./indexeddb-task-adapter";
import {
  persistStorageMode,
  restoreStorageMode,
  restoringStorageMode,
  transitionStorageMode,
  type ActivationEvidenceVerifier,
  type CutoverStateStorage,
  type StorageModeEvent,
  type StorageModeState,
} from "./storage-mode";

interface CutoverAppProps {
  controller: LegacyMigrationController;
  adapter: IndexedDbTaskAdapter;
  legacySource: () => string | null;
  stateStorage: CutoverStateStorage;
  verifyActivation: ActivationEvidenceVerifier;
}
const errorMessage = (error: unknown): string =>
  error instanceof StorageError || error instanceof Error
    ? error.message
    : "An unknown local storage error occurred.";

export function CutoverApp({
  controller,
  adapter,
  legacySource,
  stateStorage,
  verifyActivation,
}: CutoverAppProps): ReactElement {
  const [mode, setMode] = useState<StorageModeState>(restoringStorageMode);
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [recovery, setRecovery] = useState<MigrationRecoveryReport | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [title, setTitle] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const rawLegacy = useMemo(() => legacySource(), [legacySource]);

  useEffect(() => {
    let current = true;
    void restoreStorageMode(stateStorage, verifyActivation).then((restored) => {
      if (current) setMode(restored);
    });
    return () => {
      current = false;
    };
  }, [stateStorage, verifyActivation]);

  const dispatch = (event: StorageModeEvent): void => {
    setMode((current) => {
      const next = transitionStorageMode(current, event);
      const persisted = persistStorageMode(stateStorage, next);
      return persisted.ok ? next : persisted.recovery;
    });
  };

  useEffect(() => {
    if (mode.phase !== "indexeddb-active") return;
    return adapter.observe(setTasks, (error) => {
      setNotice(`IndexedDB update failed: ${error.message}`);
    });
  }, [adapter, mode.phase]);

  const inspectAndPreview = async (): Promise<void> => {
    dispatch({ type: "preview-requested" });
    setNotice(null);
    try {
      const result = await controller.preview();
      if (result.status === "no-source") {
        dispatch({ type: "recover-to-legacy" });
        setNotice("No legacy localStorage task source was found.");
        return;
      }
      setPreview(result.preview);
      dispatch({ type: "preview-ready", fingerprint: result.preview.fingerprint });
    } catch (error) {
      dispatch({ type: "migration-failed", message: errorMessage(error) });
    }
  };

  const execute = async (): Promise<void> => {
    if (!preview) return;
    dispatch({ type: "confirmed", fingerprint: preview.fingerprint });
    try {
      const result = await controller.confirmAndExecute({
        confirmed: true,
        previewFingerprint: preview.fingerprint,
      });
      if (result.status === "preview-stale") {
        dispatch({
          type: "migration-failed",
          message: "Legacy data changed after preview. Create a new preview before retrying.",
        });
        return;
      }
      if (result.status !== "executed") {
        dispatch({ type: "migration-failed", message: "Migration was not executed." });
        return;
      }
      if (
        result.migration.status !== "migrated" &&
        result.migration.status !== "already-migrated"
      ) {
        dispatch({
          type: "migration-failed",
          message:
            result.migration.status === "failed"
              ? result.migration.error.message
              : `Migration stopped with status: ${result.migration.status}.`,
        });
        return;
      }
      setRecovery(result.recovery);
      dispatch({ type: "migration-succeeded" });
      if (
        result.recovery.committed &&
        result.recovery.snapshotPreserved &&
        result.recovery.verificationPreserved &&
        result.recovery.conflicts.length === 0
      ) {
        dispatch({ type: "verification-succeeded" });
      } else {
        dispatch({
          type: "verification-failed",
          message: "Migration committed but verification or recovery metadata is incomplete.",
        });
      }
    } catch (error) {
      dispatch({ type: "migration-failed", message: errorMessage(error) });
    }
  };

  const submitTask = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    try {
      await adapter.create(title);
      setTitle("");
      setNotice(null);
    } catch (error) {
      setNotice(errorMessage(error));
    }
  };

  const runTaskAction = async (action: () => Promise<unknown>): Promise<void> => {
    try {
      await action();
      setNotice(null);
    } catch (error) {
      setNotice(
        error instanceof StorageError && error.code === "conflict"
          ? "This task changed in another tab. The current list has been reloaded."
          : errorMessage(error)
      );
    }
  };

  const cancel = (): void => {
    setPreview(null);
    dispatch({ type: "cancelled" });
  };

  return (
    <main className="cutover-shell">
      <h1 className="cutover-heading">Development storage cutover</h1>
      <p className="cutover-muted">
        This isolated tool never deletes or rewrites the original
        localStorage[&quot;items&quot;] value.
      </p>
      <p className="cutover-status" aria-live="polite">
        Storage mode: <strong>{mode.phase}</strong>
      </p>
      <details className="cutover-details">
        <summary>Inspect preserved source</summary>
        <pre className="cutover-source">{rawLegacy ?? "No source"}</pre>
      </details>
      {notice && <p role="alert" className="cutover-alert">{notice}</p>}
      {mode.message && <p role="status" className="cutover-info">{mode.message}</p>}

      {mode.phase === "legacy" && (
        <section aria-labelledby="legacy-title" className="cutover-section">
          <h2 id="legacy-title" className="cutover-subheading">Preserved legacy source</h2>
          <p>{rawLegacy === null ? "No legacy source found." : `${rawLegacy.length} source bytes found.`}</p>
          <button type="button" onClick={() => void inspectAndPreview()} className="cutover-button cutover-primary">
            Preview migration
          </button>
        </section>
      )}

      {mode.phase === "migration-preview" && <p role="status" className="cutover-section">Preparing migration preview…</p>}

      {mode.phase === "migration-confirmation" && preview && (
        <section aria-labelledby="preview-title" className="cutover-section">
          <h2 id="preview-title" className="cutover-subheading">Migration preview</h2>
          <dl className="cutover-counts">
            <dt>Importable</dt><dd>{preview.importableCount}</dd>
            <dt>Quarantined</dt><dd>{preview.quarantinedCount}</dd>
            <dt>Collisions</dt><dd>{preview.collisions.length}</dd>
          </dl>
          <p className="cutover-status">Original localStorage will remain preserved byte-for-byte.</p>
          {preview.issues.length > 0 && (
            <ul aria-label="Migration warnings" className="cutover-warnings">
              {preview.issues.map((issue, index) => (
                <li key={`${issue.code}-${issue.sourceIndex ?? "source"}-${index}`}>{issue.message}</li>
              ))}
            </ul>
          )}
          <div className="cutover-actions">
            <button type="button" onClick={() => void execute()} className="cutover-button cutover-success">Confirm migration</button>
            <button type="button" onClick={cancel} className="cutover-button">Cancel</button>
          </div>
        </section>
      )}

      {mode.phase === "migration-execution" && <p role="status" className="cutover-section">Migration is running. Legacy mode remains authoritative.</p>}

      {mode.phase === "migration-verification" && (
        <section aria-labelledby="verify-title" className="cutover-section">
          <h2 id="verify-title" className="cutover-subheading">Migration verified</h2>
          <p>Snapshot preserved: {recovery?.snapshotPreserved ? "yes" : "unknown"}</p>
          <p>Verification preserved: {recovery?.verificationPreserved ? "yes" : "unknown"}</p>
          <p>Rollback conflicts: {recovery?.conflicts.length ?? 0}</p>
          <button type="button" onClick={() => dispatch({ type: "activated" })} className="cutover-button cutover-success">
            Make IndexedDB authoritative in this development tool
          </button>
        </section>
      )}

      {mode.phase === "recovery-required" && (
        <section aria-labelledby="recovery-title" className="cutover-section">
          <h2 id="recovery-title" className="cutover-subheading">Recovery review required</h2>
          <p>Legacy data remains authoritative and preserved. No rollback or deletion has run.</p>
          <button type="button" onClick={() => dispatch({ type: "recover-to-legacy" })} className="cutover-button cutover-primary">Return to legacy mode</button>
        </section>
      )}

      {mode.phase === "indexeddb-active" && (
        <section aria-labelledby="tasks-title" className="cutover-section">
          <h2 id="tasks-title" className="cutover-subheading">IndexedDB checklist</h2>
          <form aria-label="Add IndexedDB task" onSubmit={(event) => void submitTask(event)} className="cutover-status">
            <label htmlFor="indexeddb-task" className="sr-only">Add a task</label>
            <input id="indexeddb-task" value={title} onChange={(event) => setTitle(event.target.value)} className="cutover-input" />
          </form>
          <ul className="cutover-list">
            {tasks.map((task) => (
              <li key={task.id} className="cutover-task">
                <input id={`indexeddb-${task.id}`} type="checkbox" checked={task.status === "completed"} onChange={() => void runTaskAction(() => adapter.toggle(task))} />
                <label htmlFor={`indexeddb-${task.id}`} className="cutover-task-label">{task.title}</label>
                <button type="button" aria-label={`Delete ${task.title}`} onClick={() => void runTaskAction(() => adapter.delete(task))}>Delete</button>
              </li>
            ))}
          </ul>
          {tasks.length > 0 && (
            <button type="button" className="cutover-button cutover-danger" onClick={() => {
              if (window.confirm("Clear all IndexedDB tasks? Legacy data will remain preserved.")) {
                void runTaskAction(() => adapter.clear(tasks));
              }
            }}>Clear list</button>
          )}
        </section>
      )}
    </main>
  );
}
