import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type FormEvent, type ReactElement } from "react";
import { v4 as uuidv4 } from "uuid";
import Hero from "./components/Hero";
import { AppShell, destinations, type Destination } from "./components/AppShell";
import { DynamicImportBoundary } from "./components/DynamicImportBoundary";
import { List } from "./components/List";
import { TaskEditor, type EditResult } from "./components/TaskEditor";
import type { SubtaskAction } from "./components/Subtasks";
import { TaskViewControls } from "./components/TaskViewControls";
import { validateTaskTitle } from "./task-title";
import { emptyDetails, linkVersions, localCalendarDate, tagsByTask, taskDetails, type TagSnapshot, type TaskDetails } from "./task-details";
import { emptyFilters, hasFilters, indexTasks, legacySorts, moveItem, organizeTasks, readSort, searchTerms, SORT_KEY, type Sort } from "./task-organization";
import { holdStorageAuthority, STORAGE_AUTHORITY_LOCK, withStorageAuthority } from "./cutover/authority-coordinator";
import {
  CUTOVER_STATE_KEY, initialStorageMode, isRestoringStorageMode, parsePersistedState, persistStorageMode, restoreStorageMode,
  transitionStorageMode, type StorageModeEvent, type StorageModeState,
} from "./cutover/storage-mode";
import type { Subtask, Task as IndexedTask } from "./data/models";
import type { MigrationPreview, MigrationRecoveryReport } from "./data/migration-controller";
import type { ProductionStorageRuntime } from "./production-storage";
import { isUpdateReady, setUpdateBlocked, subscribeToUpdate } from "./serviceWorkerUpdateGuard";
import { isTaskArray, type Task } from "./types";
import { useTheme } from "./theme";

const STORAGE_KEY = "items";
type EditSnapshot = {
  task: Task;
  creating: boolean;
  details: TaskDetails | undefined;
  links: string | undefined;
  revision: number | null;
  authority: string | null;
  generation: number;
};
const LazyStorageMigrationPanel = lazy(() =>
  import("./components/StorageMigrationPanel").then((module) => ({
    default: module.StorageMigrationPanel,
  }))
);
const loadDefaultRuntime = async (): Promise<ProductionStorageRuntime> => {
  const module = await import("./production-storage");
  return module.createProductionStorageRuntime(window.localStorage);
};

interface AppProps {
  runtime?: ProductionStorageRuntime;
  loadRuntime?: () => Promise<ProductionStorageRuntime>;
}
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
  error instanceof Error ? error.message : "An unknown local storage error occurred.";
const isStorageConflict = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "conflict";
const migrationInProgress = (phase: StorageModeState["phase"]): boolean =>
  phase === "migration-preview" || phase === "migration-confirmation" ||
  phase === "migration-execution" || phase === "migration-verification";
const destinationIds = new Set<string>(destinations.map(([id]) => id));
const readDestination = (): Destination => {
  const value = window.location.hash.replace(/^#\/?/, "");
  return destinationIds.has(value) ? value as Destination : "today";
};

const App = ({ runtime: suppliedRuntime, loadRuntime }: AppProps): ReactElement => {
  const stateStorage = suppliedRuntime?.stateStorage ?? window.localStorage;
  const [runtime, setRuntime] = useState<ProductionStorageRuntime | null>(suppliedRuntime ?? null);
  const runtimeRef = useRef<ProductionStorageRuntime | null>(suppliedRuntime ?? null);
  const runtimePromise = useRef<Promise<ProductionStorageRuntime> | null>(null);
  const [mode, setMode] = useState(() => initialStorageMode(stateStorage));
  const modeRef = useRef(mode);
  const publishMode = useCallback((next: StorageModeState) => {
    modeRef.current = next;
    setMode(next);
  }, []);
  const migrationRelease = useRef<(() => void) | null>(null);
  const migrationStarting = useRef(false);
  const migrationExecuting = useRef(false);
  const mounted = useRef(false);
  const [waiting, setWaiting] = useState(false);
  const [restoring, setRestoring] = useState(isRestoringStorageMode(mode));
  const [runtimeLoading, setRuntimeLoading] = useState(false);
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [recovery, setRecovery] = useState<MigrationRecoveryReport | null>(null);
  const [text, setText] = useState("");
  const [storedState] = useState(loadStoredItems);
  const [legacyItems, setLegacyItems] = useState(() => storedState.items);
  const [indexedItems, setIndexedItems] = useState<IndexedTask[]>([]);
  const [subtasks, setSubtasks] = useState<Subtask[]>([]);
  const subtasksByParent = useMemo(() => {
    const groups = new Map<string, Subtask[]>();
    for (const subtask of subtasks) {
      const siblings = groups.get(subtask.taskId);
      if (siblings) siblings.push(subtask);
      else groups.set(subtask.taskId, [subtask]);
    }
    return groups;
  }, [subtasks]);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(emptyFilters);
  const [preferredSort, setPreferredSort] = useState(readSort);
  const [tagSnapshot, setTagSnapshot] = useState<TagSnapshot>({ tags: [], links: [] });
  const indexedDetails = useMemo(() => {
    const assignments = tagsByTask(tagSnapshot);
    return new Map(indexedItems.map((task) => [task.id, taskDetails(task, assignments.get(task.id) ?? [])]));
  }, [indexedItems, tagSnapshot]);
  const [storageWarning, setStorageWarning] = useState(storedState.warning);
  const [announcement, setAnnouncement] = useState("");
  const [editor, setEditor] = useState<EditSnapshot | null>(null);
  const [authorityGeneration, setAuthorityGeneration] = useState(0);
  const [destination, setDestination] = useState<Destination>(readDestination);
  const [theme, setTheme] = useTheme();
  const mutationPending = useRef(false);
  const submissionPending = useRef(false);
  const requiresInitialRestore = useRef(isRestoringStorageMode(mode));
  const restoredPreview = useRef<string | null>(null);

  const enterRecovery = useCallback((message: string): void => {
    publishMode(transitionStorageMode(modeRef.current, { type: "migration-failed", message }));
    setRestoring(false);
  }, [publishMode]);

  const ensureRuntime = useCallback(async (): Promise<ProductionStorageRuntime> => {
    if (runtimeRef.current) return runtimeRef.current;
    if (!runtimePromise.current) {
      setRuntimeLoading(true);
      const loader = loadRuntime ?? loadDefaultRuntime;
      runtimePromise.current = loader().then((loaded) => {
        runtimeRef.current = loaded;
        setRuntime(loaded);
        return loaded;
      });
    }
    try {
      return await runtimePromise.current;
    } catch (error) {
      runtimePromise.current = null;
      enterRecovery(`Required local storage code could not be loaded: ${errorMessage(error)}. No storage mode was activated.`);
      throw error;
    } finally {
      setRuntimeLoading(false);
    }
  }, [enterRecovery, loadRuntime]);

  useEffect(() => {
    mounted.current = true;
    let current = true;
    let request = 0;
    let wait: AbortController | undefined;
    const restore = (): void => {
      if (migrationRelease.current) return;
      wait?.abort();
      const ticket = ++request;
      restoredPreview.current = null;
      setRestoring(true);
      const initial = initialStorageMode(stateStorage);
      if (!isRestoringStorageMode(initial)) {
        publishMode(initial);
        setWaiting(false);
        setRestoring(false);
        return;
      }
      let raw: string | null = null;
      const snapshot = {
        getItem: (key: string) => {
          raw = stateStorage.getItem(key);
          return raw;
        },
        setItem: stateStorage.setItem.bind(stateStorage),
      };
      void withStorageAuthority(navigator.locks, () => restoreStorageMode(snapshot, async (fingerprint) => {
        const loaded = await ensureRuntime();
        return loaded.verifyActivation(fingerprint);
      }))
        .then((outcome) => {
          if (!current || ticket !== request) return;
          if (outcome.status === "busy") {
            setWaiting(true);
            wait = new AbortController();
            void navigator.locks.request(STORAGE_AUTHORITY_LOCK, { signal: wait.signal }, (lock) => !!lock)
              .then((acquired) => { if (acquired && current && ticket === request) restore(); })
              .catch(() => {
                if (current && ticket === request && !wait?.signal.aborted) {
                  setWaiting(false);
                  enterRecovery("Waiting for storage coordination failed. Task changes are disabled.");
                }
              });
            return;
          }
          setWaiting(false);
          if (outcome.status !== "completed") {
            enterRecovery("Storage authority could not be coordinated. Task changes are disabled.");
            return;
          }
          const restored = outcome.value;
          const phase = raw === null ? null : parsePersistedState(raw)?.phase;
          if (restored.phase === "legacy" && (phase === "migration-preview" || phase === "migration-confirmation")) restoredPreview.current = raw;
          publishMode(restored);
          setRestoring(false);
        })
        .catch(() => undefined);
    };
    if (requiresInitialRestore.current) restore();
    const handleStorage = (event: StorageEvent): void => {
      if (event.key === CUTOVER_STATE_KEY || event.key === null) {
        setAuthorityGeneration((generation) => generation + 1);
        restore();
      }
      if ((event.key === STORAGE_KEY || event.key === null) && modeRef.current.phase === "legacy") {
        const stored = loadStoredItems();
        if (stored.canPersist) setLegacyItems(stored.items);
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => {
      current = false;
      mounted.current = false;
      wait?.abort();
      if (!migrationExecuting.current) {
        migrationRelease.current?.();
        migrationRelease.current = null;
      }
      window.removeEventListener("storage", handleStorage);
    };
  }, [ensureRuntime, enterRecovery, publishMode, stateStorage]);

  useEffect(() => {
    setUpdateBlocked(() => editor !== null || migrationInProgress(mode.phase));
    return () => setUpdateBlocked(null);
  }, [editor, mode.phase]);

  useEffect(() => {
    if (mode.phase !== "indexeddb-active" || restoring || !runtime) return;
    return runtime.adapter.observe(setIndexedItems, (error) => {
      setStorageWarning(`IndexedDB update failed: ${error.message}`);
    }, setTagSnapshot, setSubtasks);
  }, [mode.phase, restoring, runtime]);

  useEffect(() => { submissionPending.current = false; }, [text]);

  useEffect(() => {
    const updateDestination = (): void => setDestination(readDestination());
    window.addEventListener("hashchange", updateDestination);
    return () => window.removeEventListener("hashchange", updateDestination);
  }, []);


  const releaseMigration = () => {
    migrationRelease.current?.();
    migrationRelease.current = null;
  };
  const dispatch = (event: StorageModeEvent): boolean => {
    if (!migrationRelease.current) return false;
    try {
      const next = transitionStorageMode(modeRef.current, event);
      const persisted = persistStorageMode(stateStorage, next);
      const resolved = persisted.ok ? next : persisted.recovery;
      publishMode(resolved);
      if (!migrationInProgress(resolved.phase)) releaseMigration();
      return persisted.ok;
    } catch {
      enterRecovery("Storage status could not be saved.");
      releaseMigration();
      return false;
    }
  };

  const coordinated = async <T,>(operation: () => T | Promise<T>): Promise<T> => {
    const result = await withStorageAuthority(navigator.locks, operation);
    if (result.status === "completed") return result.value;
    if (result.status === "failed") throw result.error;
    throw new Error(result.status === "busy" ? "Task storage is busy in another tab. Try again after it finishes." : "This browser cannot coordinate task storage. Changes are disabled.");
  };

  const assertLegacyAuthority = () => {
    const raw = stateStorage.getItem(CUTOVER_STATE_KEY);
    const phase = raw === null ? "legacy" : parsePersistedState(raw)?.phase;
    if (phase !== "legacy" && !(raw !== null && raw === restoredPreview.current)) throw new Error("Storage mode changed. No task changes were saved.");
  };

  const mutateLegacy = (change: (items: Task[]) => Task[], success: string): Promise<boolean> =>
    coordinated(() => {
      assertLegacyAuthority();
      const stored = loadStoredItems();
      if (!stored.canPersist) return false;
      return updateLegacyItems(change(stored.items), success);
    }).catch((error: unknown) => {
      setAnnouncement("");
      setStorageWarning(errorMessage(error));
      return false;
    });

  const [unsavedTitle, setUnsavedTitle] = useState<string | null>(null);
  const updateLegacyItems = (next: Task[], success: string, editorFeedback = false): boolean => {
    setAnnouncement("");
    if (!storedState.canPersist) return false;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setLegacyItems(next);
      setStorageWarning(null);
      setAnnouncement(success);
      return true;
    } catch {
      if (!editorFeedback) setStorageWarning("Your changes could not be saved to this browser. Please try again.");
      return false;
    }
  };

  const submitLegacyTask = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const title = text.trim();
    if (!title || submissionPending.current) return;
    const validation = validateTaskTitle(title);
    if (validation) { setAnnouncement(""); setStorageWarning(validation); return; }
    submissionPending.current = true;
    void mutateLegacy((items) => [{ id: uuidv4(), checked: false, title }, ...items], `Added ${title}`).then((saved) => {
      setUnsavedTitle(saved ? null : title);
      if (saved) setText((current) => current.trim() === title ? "" : current);
      submissionPending.current = false;
    });
  };

  const runIndexedAction = async (action: () => Promise<unknown>, success: string, failure: string): Promise<boolean> => {
    if (mutationPending.current) return false;
    mutationPending.current = true;
    setAnnouncement("");
    setStorageWarning(null);
    try {
      await coordinated(async () => {
        const verified = runtime && await restoreStorageMode(stateStorage, runtime.verifyActivation);
        if (!verified || verified.phase !== "indexeddb-active" || verified.fingerprint !== mode.fingerprint) throw new Error("Storage authority changed.");
        await action();
      });
      setAnnouncement(success);
      return true;
    } catch (error) {
      setStorageWarning(isStorageConflict(error)
        ? "This task changed in another tab. The current IndexedDB list was reloaded without overwriting it."
        : failure);
      return false;
    } finally {
      mutationPending.current = false;
    }
  };

  const submitIndexedTask = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const title = text.trim();
    if (!title || submissionPending.current) return;
    const validation = validateTaskTitle(title);
    if (validation) { setAnnouncement(""); setStorageWarning(validation); return; }
    submissionPending.current = true;
    if (!runtime) {
      submissionPending.current = false;
      enterRecovery("IndexedDB code is unavailable. Editing remains disabled.");
      return;
    }
    void runIndexedAction(() => runtime.adapter.create(title), `Added ${title}`, "Task could not be added. Please try again.").then((saved) => {
      if (saved) setText((current) => current.trim() === title ? "" : current);
      submissionPending.current = false;
    });
  };

  const inspectAndPreview = async (): Promise<void> => {
    if (editor || migrationRelease.current || migrationStarting.current) return;
    migrationStarting.current = true;
    const lease = await holdStorageAuthority(navigator.locks);
    migrationStarting.current = false;
    if (lease.status !== "completed") {
      setStorageWarning(lease.status === "busy" ? "Storage is busy in another tab." : "Migration requires browser storage coordination.");
      return;
    }
    if (!mounted.current) { lease.value(); return; }
    migrationRelease.current = lease.value;
    setStorageWarning(null);
    try {
      assertLegacyAuthority();
      if (!dispatch({ type: "preview-requested" })) return;
      const loaded = await ensureRuntime();
      const result = await loaded.controller.preview();
      if (!mounted.current || !migrationRelease.current) return;
      if (result.status === "no-source") {
        dispatch({ type: "recover-to-legacy" });
        setStorageWarning("No legacy localStorage task source was found.");
        return;
      }
      setPreview(result.preview);
      dispatch({ type: "preview-ready", fingerprint: result.preview.fingerprint });
    } catch (error) {
      if (modeRef.current.phase === "migration-preview" || modeRef.current.phase === "recovery-required") {
        dispatch({ type: "migration-failed", message: `Required local storage code or preview could not be loaded: ${errorMessage(error)}` });
      }
      else { releaseMigration(); setStorageWarning(errorMessage(error)); }
    }
  };

  const executeMigration = async (): Promise<void> => {
    if (!preview || !migrationRelease.current || migrationExecuting.current || modeRef.current.phase !== "migration-confirmation") return;
    if (!dispatch({ type: "confirmed", fingerprint: preview.fingerprint })) return;
    migrationExecuting.current = true;
    try {
      const loaded = await ensureRuntime();
      const result = await loaded.controller.confirmAndExecute({ confirmed: true, previewFingerprint: preview.fingerprint });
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
    } finally {
      migrationExecuting.current = false;
      if (!mounted.current) releaseMigration();
    }
  };

  const activateIndexedDb = (): void => { if (!migrationExecuting.current) dispatch({ type: "activated" }); };
  const recoverLegacy = async () => {
    const lease = await holdStorageAuthority(navigator.locks);
    if (lease.status !== "completed") { setStorageWarning("Storage coordination is unavailable or busy."); return; }
    if (!mounted.current) { lease.value(); return; }
    migrationRelease.current = lease.value;
    const current = await restoreStorageMode(stateStorage, runtimeRef.current?.verifyActivation ??
      (async () => ({ valid: true, message: "Active storage cannot be reassigned without verification." })));
    if (!mounted.current || !migrationRelease.current || current.phase !== "recovery-required") {
      releaseMigration();
      setStorageWarning("Storage mode changed. Review the current storage status.");
      return;
    }
    setPreview(null);
    setRecovery(null);
    dispatch({ type: "recover-to-legacy" });
  };
  const indexedListItems = useMemo(() => indexedItems.map(({ id, status, title }) =>
    ({ id, checked: status === "completed", title })), [indexedItems]);
  const editable = !!navigator.locks && !restoring && (mode.phase === "legacy" || mode.phase === "indexeddb-active");
  const rich = mode.phase === "indexeddb-active";
  const visibleItems = rich ? indexedListItems : legacyItems;
  const allowedFilters = useMemo(() => rich ? filters : { ...emptyFilters, status: filters.status }, [rich, filters]);
  const sort = rich || legacySorts.includes(preferredSort) ? preferredSort : "manual";
  const filteredView = hasFilters(allowedFilters) || searchTerms(query).length > 0;
  const canMove = !filteredView && sort === "manual";
  const taskIndex = useMemo(() => indexTasks(visibleItems, rich ? indexedDetails : undefined, indexedItems, subtasksByParent),
    [visibleItems, rich, indexedDetails, indexedItems, subtasksByParent]);
  const today = localCalendarDate(new Date());
  const results = useMemo(() => organizeTasks(taskIndex, query, allowedFilters, sort, today), [taskIndex, query, allowedFilters, sort, today]);
  const changeSort = (value: Sort) => {
    setPreferredSort(value);
    try { localStorage.setItem(SORT_KEY, value); } catch { /* The current view still works. */ }
  };
  const editorUnavailable = !!editor && (!editable || editor.generation !== authorityGeneration ||
    (editor.revision === null ? mode.phase !== "legacy" : mode.phase !== "indexeddb-active"));

  const openEditor = (task: Task | null): void => {
    if (!editable || mutationPending.current) return;
    try {
      const indexed = mode.phase === "indexeddb-active";
      const indexedTask = indexed && task ? indexedItems.find(({ id }) => id === task.id) : undefined;
      if ((indexed && task && !indexedTask) || (!indexed && !task)) return;
      const authority = stateStorage.getItem(CUTOVER_STATE_KEY);
      const persisted: unknown = authority === null ? null : JSON.parse(authority);
      const isRestoredPreview = mode.phase === "legacy" && authority !== null && authority === restoredPreview.current;
      if (authority !== null && !isRestoredPreview && (typeof persisted !== "object" || persisted === null ||
        !("phase" in persisted) || persisted.phase !== mode.phase ||
        !("fingerprint" in persisted) || persisted.fingerprint !== mode.fingerprint ||
        !("version" in persisted) || persisted.version !== mode.version ||
        !("activationVerified" in persisted) || persisted.activationVerified !== mode.activationVerified)) {
        setStorageWarning("Storage mode changed. Reload before editing.");
        return;
      }
      if (authority === null && mode.phase !== "legacy") return;
      setEditor({
        task: task ?? { id: "", title: text, checked: false },
        creating: task === null,
        revision: indexed ? indexedTask?.revision ?? 0 : null,
        details: indexedTask ? indexedDetails.get(indexedTask.id) : indexed ? emptyDetails : undefined,
        links: indexedTask ? linkVersions(tagSnapshot.links, indexedTask.id) : undefined,
        authority,
        generation: authorityGeneration,
      });
    } catch {
      setStorageWarning("Storage mode could not be checked. Try again before editing.");
    }
  };

  const editorHasAuthority = (): boolean => !!editor && !editorUnavailable &&
    stateStorage.getItem(CUTOVER_STATE_KEY) === editor.authority;
  const authorityError: EditResult = { ok: false, message: "Storage mode changed. Reopen the task in the current mode." };
  const missingTask: EditResult = { ok: false, message: "This task is no longer available. Your draft has not been saved." };
  const uniqueLegacyTask = (items: Task[], id: string): Task | undefined => {
    const matches = items.filter((task) => task.id === id);
    return matches.length === 1 ? matches[0] : undefined;
  };

  const reviewEdit = async (): Promise<EditResult> => {
    if (!editor || !editorHasAuthority()) return authorityError;
    if (editor.revision === null) {
      const stored = loadStoredItems();
      if (!stored.canPersist) return { ok: false, message: "Saved tasks could not be read. Try again.", conflict: true };
      setLegacyItems(stored.items);
      const task = uniqueLegacyTask(stored.items, editor.task.id);
      if (!task) return missingTask;
      setEditor({ ...editor, task });
    } else {
      const current = await runtime?.adapter.readDetails(editor.task.id);
      if (!current) return missingTask;
      const { task, snapshot } = current;
      setEditor({ ...editor, task: { id: task.id, title: task.title, checked: task.status === "completed" }, revision: task.revision,
        details: taskDetails(task, tagsByTask(snapshot).get(task.id) ?? []), links: linkVersions(snapshot.links, task.id) });
    }
    return { ok: true };
  };

  const saveEditLocked = async (title: string, details?: TaskDetails): Promise<EditResult> => {
    if (!editor || !editorHasAuthority()) return authorityError;
    const detailsChanged = JSON.stringify(details) !== JSON.stringify(editor.details);
    if (!editor.creating && title === editor.task.title && !detailsChanged) return { ok: true };
    const success = `${editor.creating ? "Added" : "Updated"} ${title}`;
    setAnnouncement("");
    setStorageWarning(null);
    if (editor.revision === null) {
      const stored = loadStoredItems();
      if (!stored.canPersist) return { ok: false, message: "Saved tasks could not be read. Your draft is still here." };
      const current = uniqueLegacyTask(stored.items, editor.task.id);
      if (!current) { setLegacyItems(stored.items); return missingTask; }
      if (current.title !== editor.task.title || current.checked !== editor.task.checked) {
        setLegacyItems(stored.items);
        return { ok: false, conflict: true, message: "This task changed in another tab. Review the latest version before trying again." };
      }
      if (!updateLegacyItems(stored.items.map((task) => task === current ? { ...task, title } : task), success, true)) {
        return { ok: false, message: "The title could not be saved. Try again." };
      }
    } else {
      if (!runtime || mutationPending.current) return { ok: false, message: "Task storage is busy. Try again." };
      mutationPending.current = true;
      try {
        const verified = await restoreStorageMode(stateStorage, runtime.verifyActivation);
        if (verified.phase !== "indexeddb-active" || verified.fingerprint !== mode.fingerprint || !editorHasAuthority()) return authorityError;
        if (editor.creating && details) {
          await runtime.adapter.createDetailed(title, details);
          setText((current) => current === editor.task.title ? "" : current);
        } else if (detailsChanged && details && editor.links !== undefined) {
          await runtime.adapter.saveDetails(editor.task.id, editor.revision, editor.links, title, details);
        } else {
          await runtime.adapter.rename(editor.task.id, editor.revision, title);
        }
        setAnnouncement(success);
      } catch (error) {
        if (isStorageConflict(error)) return { ok: false, conflict: true, message: "This task changed in another tab. Review the latest version before trying again." };
        if (typeof error === "object" && error !== null && "code" in error && error.code === "not-found") return missingTask;
        if (typeof error === "object" && error !== null && "code" in error && error.code === "validation-failed") return { ok: false, message: errorMessage(error) };
        return { ok: false, message: editor.creating ? "The task could not be created. Try again." : detailsChanged ? "The task details could not be saved. Try again." : "The title could not be saved. Try again." };
      } finally {
        mutationPending.current = false;
      }
    }
    return { ok: true };
  };
  const saveEdit = (title: string, details?: TaskDetails): Promise<EditResult> =>
    coordinated(() => saveEditLocked(title, details)).catch((error: unknown) => ({ ok: false, message: errorMessage(error) }));

  const performSubtask = async (action: SubtaskAction): Promise<string | null> => {
    if (!editor || !runtime || mutationPending.current) return "Task storage is busy. Try again.";
    mutationPending.current = true;
    try {
      await coordinated(async () => {
        const verified = await restoreStorageMode(stateStorage, runtime.verifyActivation);
        if (!editorHasAuthority() || verified.phase !== "indexeddb-active" || verified.fingerprint !== mode.fingerprint) {
          throw new Error("Storage mode changed. Reopen the editor before making changes.");
        }
        const parent = editor.task.id;
        if ("item" in action && action.item.taskId !== parent) throw new Error("This subtask does not belong to the open task.");
        const adapter = runtime.adapter;
        switch (action.type) {
          case "add": await adapter.addSubtask(parent, action.title); break;
          case "edit": await adapter.updateSubtask(action.item, { title: action.title }); break;
          case "toggle": await adapter.updateSubtask(action.item, { checked: !action.item.checked }); break;
          case "delete": await adapter.deleteSubtask(action.item); break;
          case "move": await adapter.moveSubtask(parent, subtasksByParent.get(parent) ?? [], action.index, action.direction); break;
        }
      });
      return null;
    } catch (error) {
      return isStorageConflict(error) ? "Subtasks changed in another tab. Review the current list before trying again." :
        `Subtask change could not be saved. ${errorMessage(error)}`;
    } finally {
      mutationPending.current = false;
    }
  };

  const moveTask = (index: number, direction: -1 | 1): void => {
    const item = visibleItems[index];
    if (!canMove || !item || !visibleItems[index + direction]) return;
    const success = `Moved ${item.title} ${direction < 0 ? "up" : "down"}.`;
    if (rich && runtime) {
      void runIndexedAction(() => runtime.adapter.moveTask(indexedItems, index, direction), success, "Task order could not be saved. Try again.");
    } else if (!rich) {
      void mutateLegacy((current) => {
        if (JSON.stringify(current) !== JSON.stringify(legacyItems)) throw new Error("Task order changed in another tab. Try again.");
        return moveItem(current, index, direction);
      }, success);
    }
  };

  const deleteItem = (id: string): void => {
    const item = visibleItems.find((candidate) => candidate.id === id);
    if (mode.phase === "legacy") {
      if (item) void mutateLegacy((items) => {
        const latest = uniqueLegacyTask(items, id);
        if (!latest || latest.title !== item.title || latest.checked !== item.checked) throw new Error("This task changed in another tab.");
        return items.filter((task) => task.id !== id);
      }, `Deleted ${item.title}`);
      return;
    }
    const task = indexedItems.find((item) => item.id === id);
    if (task && runtime) void runIndexedAction(() => runtime.adapter.delete(task), `Deleted ${task.title}`, "Task could not be deleted. Please try again.");
  };

  const checkedItem = (id: string): void => {
    const item = visibleItems.find((candidate) => candidate.id === id);
    if (mode.phase === "legacy") {
      if (item) void mutateLegacy((items) => {
        const latest = uniqueLegacyTask(items, id);
        if (!latest || latest.title !== item.title || latest.checked !== item.checked) throw new Error("This task changed in another tab.");
        return items.map((task) => task.id === id ? { ...task, checked: !task.checked } : task);
      }, `${item.checked ? "Reopened" : "Completed"} ${item.title}`);
      return;
    }
    const task = indexedItems.find((item) => item.id === id);
    if (task && runtime) void runIndexedAction(() => runtime.adapter.toggle(task), `${task.status === "completed" ? "Reopened" : "Completed"} ${task.title}`, "Task status could not be saved. Please try again.");
  };

  const clearItems = (): void => {
    if (mutationPending.current || !window.confirm("Clear all tasks? This cannot be undone.")) return;
    if (mode.phase === "legacy") void mutateLegacy((items) => {
      if (JSON.stringify(items) !== JSON.stringify(legacyItems)) throw new Error("The task list changed in another tab. Review it before clearing.");
      return [];
    }, "Cleared all tasks");
    else if (runtime) void runIndexedAction(() => runtime.adapter.clear(indexedItems), "Cleared all tasks", "Tasks could not be cleared. Please try again.");
  };

  const updateReady = useSyncExternalStore(subscribeToUpdate, isUpdateReady);
  const pageTitle = destinations.find(([id]) => id === destination)?.[1] ?? "Today";
  const isTaskView = destination === "today";

  return (
    <AppShell active={destination} title={pageTitle} theme={theme} onThemeChange={setTheme}>
      <Hero />
      <div aria-live="polite">
        {updateReady && <p className="notice">A Todo update is ready. Finish your work, then close all Todo tabs and app windows before reopening Todo.</p>}
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
      {!isTaskView ? (
        <section className="view-placeholder" aria-labelledby="placeholder-title">
          <span aria-hidden="true">✦</span><p className="eyebrow">Planned workspace</p>
          <h2 id="placeholder-title">{pageTitle} is coming next</h2>
          <p>This destination is ready in the navigation, but its task-management features have not been implemented yet.</p>
          <a href="#/today" className="primary-button">Return to Today</a>
        </section>
      ) : (
        <div className="today-view">
          <section className="welcome-block" aria-labelledby="today-heading">
            <p className="eyebrow">Your local workspace</p>
            <h2 id="today-heading">Make today count.</h2>
            <p>Keep the list short, make the next action clear, and enjoy the momentum.</p>
          </section>
          {storageWarning && <p role="alert" className="notice notice-error">{storageWarning}</p>}
          {unsavedTitle && mode.phase === "legacy" && <p className="notice">Unsaved task draft: <strong>{unsavedTitle}</strong></p>}
          {waiting || restoring || runtimeLoading ? (
            <p role="status" className="notice">{waiting ? "Storage is busy in another tab. Finish or cancel the operation there." : "Verifying which local task store is authoritative…"}</p>
          ) : !navigator.locks && mode.phase === "legacy" ? (
            <p role="status" className="notice">This browser cannot coordinate task storage. Saved tasks are read-only.</p>
          ) : mode.phase === "legacy" ? (
            <aside className="storage-card" aria-labelledby="storage-upgrade-title">
              <div><p className="eyebrow">Optional upgrade</p><h2 id="storage-upgrade-title">Stronger offline storage</h2></div>
              <p>Subtasks, advanced filters, and rich task details require this optional storage upgrade. Nothing is imported or activated automatically.</p>
              <button type="button" className="secondary-button" onClick={() => void inspectAndPreview()}>Preview storage upgrade</button>
            </aside>
          ) : mode.phase === "recovery-required" ? (
            <aside className="storage-card recovery-card" aria-labelledby="storage-recovery-title">
              <h2 id="storage-recovery-title">Storage recovery required</h2>
              <p>{mode.message ?? "Storage authority could not be verified."}</p>
              <p>No data was deleted or migrated automatically. Review other open tabs before choosing legacy mode.</p>
              <button type="button" className="secondary-button" disabled={!navigator.locks} onClick={() => void recoverLegacy()}>Use preserved legacy tasks</button>
            </aside>
          ) : mode.phase === "indexeddb-active" ? (
            <p role="status" className="storage-status"><span aria-hidden="true">✓</span> IndexedDB is verified and active.</p>
          ) : (
            <DynamicImportBoundary onError={(error) => dispatch({ type: "migration-failed", message: `Storage controls could not be loaded: ${error.message}.` })}>
              <Suspense fallback={<p role="status" className="notice">Loading storage controls…</p>}>
                <LazyStorageMigrationPanel mode={mode} preview={preview} onPreview={() => void inspectAndPreview()}
                  onCancel={() => { setPreview(null); dispatch({ type: "cancelled" }); }} onConfirm={() => void executeMigration()}
                  onActivate={activateIndexedDb} onRecoverLegacy={() => void recoverLegacy()} />
              </Suspense>
            </DynamicImportBoundary>
          )}
          {editable && (
            <>
              <form aria-label="Add task form" className="quick-add" onSubmit={mode.phase === "legacy" ? submitLegacyTask : submitIndexedTask}>
                <label htmlFor="new-task" className="sr-only">Add a task</label>
                <span aria-hidden="true">＋</span>
                <input id="new-task" type="text" name="text" placeholder="Enter your tasks" autoComplete="off" value={text} onChange={(event: ChangeEvent<HTMLInputElement>) => setText(event.target.value)} />
                <button type="submit" className="primary-button" disabled={!text.trim()}>Add task</button>
              </form>
              {mode.phase === "indexeddb-active" && <button type="button" className="secondary-button detailed-add" onClick={() => openEditor(null)}>Add task with details</button>}
              <TaskViewControls query={query} onQuery={setQuery} filters={allowedFilters} onFilters={setFilters}
                sort={sort} onSort={changeSort} rich={rich} tags={tagSnapshot.tags} count={results.length} />
              <List items={results} editItem={openEditor} deleteItem={deleteItem} checkedItem={checkedItem} clearItems={clearItems}
                details={rich ? indexedDetails : undefined} subtasks={rich ? subtasksByParent : undefined}
                hasTasks={visibleItems.length > 0} moveTask={canMove ? moveTask : undefined} showClear={!filteredView} />
            </>
          )}
          {!editable && (waiting || !navigator.locks) && mode.phase === "legacy" && legacyItems.length > 0 && (
            <ul aria-label="Saved tasks">{legacyItems.map((task) => <li key={task.id}>{task.title} · {task.checked ? "Completed" : "Open"}</li>)}</ul>
          )}
          {recovery && recovery.conflicts.length > 0 && <p role="alert" className="notice notice-error">Migration conflicts were detected. No records were overwritten automatically.</p>}
        </div>
      )}
      {editor && <TaskEditor title={editor.task.title} completed={editor.task.checked} creating={editor.creating}
        details={editor.details} availableTags={tagSnapshot.tags} unavailable={editorUnavailable}
        subtaskItems={editor.revision !== null && !editor.creating ? subtasksByParent.get(editor.task.id) ?? [] : undefined}
        onSubtask={performSubtask} onSave={saveEdit} onReview={reviewEdit} onClose={() => setEditor(null)} />}
    </AppShell>
  );
};

export default App;
