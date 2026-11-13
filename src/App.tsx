import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactElement } from "react";
import { v4 as uuidv4 } from "uuid";
import Hero from "./components/Hero";
import { List } from "./components/List";
import { Logo } from "./components/Logo";
import { StorageMigrationPanel } from "./components/StorageMigrationPanel";
import {
  CUTOVER_STATE_KEY, initialStorageMode, persistStorageMode, restoreStorageMode,
  transitionStorageMode, type StorageModeEvent, type StorageModeState,
} from "./cutover/storage-mode";
import { StorageError } from "./data/errors";
import type { Task as IndexedTask } from "./data/models";
import type { MigrationPreview, MigrationRecoveryReport } from "./data/migration-controller";
import { createProductionStorageRuntime, type ProductionStorageRuntime } from "./production-storage";
import { setUpdateBlocked } from "./serviceWorkerUpdateGuard";
import { isTaskArray, type Task } from "./types";

const STORAGE_KEY = "items";
interface AppProps { runtime?: ProductionStorageRuntime; }
interface StoredState { items: Task[]; canPersist: boolean; warning: string | null; }

const loadStoredItems = (): StoredState => {
  let storedItems: string | null;
  try {
    storedItems = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return { items: [], canPersist: false, warning: "Saved tasks could not be accessed. Existing browser data has not been changed, and changes made in this tab will not be saved." };
  }
  if (storedItems === null) return { items: [], canPersist: true, warning: null };
  try {
    const parsedItems: unknown = JSON.parse(storedItems);
    if (!isTaskArray(parsedItems)) throw new TypeError("Stored tasks must be an array of task records");
    return { items: parsedItems, canPersist: true, warning: null };
  } catch {
    return { items: [], canPersist: false, warning: "Saved tasks could not be loaded because the stored data is invalid. The original localStorage value has been left unchanged, and changes made in this tab will not be saved." };
  }
};

const errorMessage = (error: unknown): string =>
  error instanceof StorageError || error instanceof Error ? error.message : "An unknown local storage error occurred.";
const migrationInProgress = (phase: StorageModeState["phase"]): boolean =>
  phase === "migration-preview" || phase === "migration-confirmation" ||
  phase === "migration-execution" || phase === "migration-verification";

const App = ({ runtime: suppliedRuntime }: AppProps): ReactElement => {
  const [runtime] = useState(() => suppliedRuntime ?? createProductionStorageRuntime(window.localStorage));
  const [mode, setMode] = useState(() => initialStorageMode(runtime.stateStorage));
  const [restoring, setRestoring] = useState(mode.phase !== "legacy");
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [recovery, setRecovery] = useState<MigrationRecoveryReport | null>(null);
  const [text, setText] = useState("");
  const [storedState] = useState(loadStoredItems);
  const [legacyItems, setLegacyItems] = useState(() => storedState.items);
  const [indexedItems, setIndexedItems] = useState<IndexedTask[]>([]);
  const [storageWarning, setStorageWarning] = useState(storedState.warning);
  const itemsChanged = useRef(false);
  const submissionPending = useRef(false);
  const requiresInitialRestore = useRef(mode.phase !== "legacy");

  useEffect(() => {
    let current = true;
    const restore = (): void => {
      setRestoring(true);
      void restoreStorageMode(runtime.stateStorage, runtime.verifyActivation).then((restored) => {
        if (!current) return;
        setMode(restored);
        setRestoring(false);
      });
    };
    if (requiresInitialRestore.current) restore();
    const handleStorage = (event: StorageEvent): void => {
      if (event.key === CUTOVER_STATE_KEY) restore();
    };
    window.addEventListener("storage", handleStorage);
    return () => {
      current = false;
      window.removeEventListener("storage", handleStorage);
    };
  }, [runtime]);

  useEffect(() => {
    setUpdateBlocked(() => migrationInProgress(mode.phase));
    return () => setUpdateBlocked(null);
  }, [mode.phase]);

  useEffect(() => {
    if (mode.phase !== "indexeddb-active" || restoring) return;
    return runtime.adapter.observe(setIndexedItems, (error) => {
      setStorageWarning(`IndexedDB update failed: ${error.message}`);
    });
  }, [mode.phase, restoring, runtime]);

  useEffect(() => { submissionPending.current = false; }, [text]);

  useEffect(() => {
    if (!itemsChanged.current || !storedState.canPersist || mode.phase !== "legacy") return;
    itemsChanged.current = false;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(legacyItems));
      setStorageWarning(null);
    } catch {
      setStorageWarning("Your changes could not be saved to this browser. They are available only until this page is closed or reloaded.");
    }
  }, [legacyItems, mode.phase, storedState.canPersist]);

  const dispatch = (event: StorageModeEvent): void => {
    setMode((current) => {
      const next = transitionStorageMode(current, event);
      const persisted = persistStorageMode(runtime.stateStorage, next);
      return persisted.ok ? next : persisted.recovery;
    });
  };

  const updateLegacyItems = (updater: (items: Task[]) => Task[]): void => {
    itemsChanged.current = true;
    setLegacyItems(updater);
  };

  const submitLegacyTask = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const title = text.trim();
    if (!title || submissionPending.current) return;
    submissionPending.current = true;
    updateLegacyItems((items) => [{ id: uuidv4(), checked: false, title }, ...items]);
    setText("");
  };

  const runIndexedAction = async (action: () => Promise<unknown>): Promise<void> => {
    try {
      await action();
      setStorageWarning(null);
    } catch (error) {
      setStorageWarning(error instanceof StorageError && error.code === "conflict"
        ? "This task changed in another tab. The current IndexedDB list was reloaded without overwriting it."
        : errorMessage(error));
    }
  };

  const submitIndexedTask = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const title = text.trim();
    if (!title || submissionPending.current) return;
    submissionPending.current = true;
    void runIndexedAction(() => runtime.adapter.create(title)).finally(() => {
      setText("");
      submissionPending.current = false;
    });
  };

  const inspectAndPreview = async (): Promise<void> => {
    dispatch({ type: "preview-requested" });
    setStorageWarning(null);
    try {
      const result = await runtime.controller.preview();
      if (result.status === "no-source") {
        dispatch({ type: "recover-to-legacy" });
        setStorageWarning("No legacy localStorage task source was found.");
        return;
      }
      setPreview(result.preview);
      dispatch({ type: "preview-ready", fingerprint: result.preview.fingerprint });
    } catch (error) {
      dispatch({ type: "migration-failed", message: errorMessage(error) });
    }
  };

  const executeMigration = async (): Promise<void> => {
    if (!preview) return;
    dispatch({ type: "confirmed", fingerprint: preview.fingerprint });
    try {
      const result = await runtime.controller.confirmAndExecute({ confirmed: true, previewFingerprint: preview.fingerprint });
      if (result.status === "preview-stale") {
        dispatch({ type: "migration-failed", message: "Legacy tasks changed after preview. Create a new preview before retrying." });
        return;
      }
      if (result.status !== "executed" ||
        (result.migration.status !== "migrated" && result.migration.status !== "already-migrated")) {
        dispatch({ type: "migration-failed", message: "Migration did not complete. Preserved legacy tasks remain authoritative." });
        return;
      }
      setRecovery(result.recovery);
      dispatch({ type: "migration-succeeded" });
      if (result.recovery.committed && result.recovery.snapshotPreserved &&
        result.recovery.verificationPreserved && result.recovery.conflicts.length === 0) {
        dispatch({ type: "verification-succeeded" });
      } else {
        dispatch({ type: "verification-failed", message: "Imported data or recovery evidence could not be verified without conflicts." });
      }
    } catch (error) {
      dispatch({ type: "migration-failed", message: errorMessage(error) });
    }
  };

  const activateIndexedDb = (): void => dispatch({ type: "activated" });
  const indexedListItems: Task[] = indexedItems.map(({ id, status, title }) => ({ id, checked: status === "completed", title }));
  const editable = !restoring && (mode.phase === "legacy" || mode.phase === "indexeddb-active");
  const visibleItems = mode.phase === "indexeddb-active" ? indexedListItems : legacyItems;

  const deleteItem = (id: string): void => {
    if (mode.phase === "legacy") {
      updateLegacyItems((items) => items.filter((item) => item.id !== id));
      return;
    }
    const task = indexedItems.find((item) => item.id === id);
    if (task) void runIndexedAction(() => runtime.adapter.delete(task));
  };

  const checkedItem = (id: string): void => {
    if (mode.phase === "legacy") {
      updateLegacyItems((items) => items.map((item) => item.id === id ? { ...item, checked: !item.checked } : item));
      return;
    }
    const task = indexedItems.find((item) => item.id === id);
    if (task) void runIndexedAction(() => runtime.adapter.toggle(task));
  };

  const clearItems = (): void => {
    if (!window.confirm("Clear all tasks? This cannot be undone.")) return;
    if (mode.phase === "legacy") updateLegacyItems(() => []);
    else void runIndexedAction(() => runtime.adapter.clear(indexedItems));
  };

  return (
    <main>
      <Logo />
      <Hero />
      {storageWarning && <p role="alert" className="mx-5 mt-6 rounded-lg bg-red-900 p-3 text-sm text-white sm:mx-auto sm:max-w-xl">{storageWarning}</p>}
      {restoring ? (
        <p role="status" className="mx-5 mt-6 rounded-lg bg-gray-800 p-4 text-white sm:mx-auto sm:max-w-xl">Verifying which local task store is authoritative…</p>
      ) : (
        <StorageMigrationPanel
          mode={mode}
          preview={preview}
          onPreview={() => void inspectAndPreview()}
          onCancel={() => { setPreview(null); dispatch({ type: "cancelled" }); }}
          onConfirm={() => void executeMigration()}
          onActivate={activateIndexedDb}
          onRecoverLegacy={() => { setPreview(null); setRecovery(null); dispatch({ type: "recover-to-legacy" }); }}
        />
      )}
      {editable && (
        <>
          <form aria-label="Add task form" className="flex items-center justify-center mt-10" onSubmit={mode.phase === "legacy" ? submitLegacyTask : submitIndexedTask}>
            <label htmlFor="new-task" className="sr-only">Add a task</label>
            <input id="new-task" type="text" name="text" placeholder="Enter your tasks" className="py-2 px-5 rounded-lg bg-gray-700 text-white tracking-wide" autoComplete="off" value={text} onChange={(event: ChangeEvent<HTMLInputElement>) => setText(event.target.value)} />
          </form>
          <List items={visibleItems} deleteItem={deleteItem} checkedItem={checkedItem} clearItems={clearItems} />
        </>
      )}
      {recovery && recovery.conflicts.length > 0 && (
        <p role="alert" className="mx-5 mt-6 rounded-lg bg-red-900 p-3 text-sm text-white sm:mx-auto sm:max-w-xl">Migration conflicts were detected. No records were overwritten automatically.</p>
      )}
    </main>
  );
};

export default App;
