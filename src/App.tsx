import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type FormEvent, type ReactElement } from "react";
import { v4 as uuidv4 } from "uuid";
import Hero from "./components/Hero";
import { AppShell, destinations, type Destination } from "./components/AppShell";
import { DynamicImportBoundary } from "./components/DynamicImportBoundary";
import { List } from "./components/List";
import { TaskEditor, type EditResult } from "./components/TaskEditor";
import type { SubtaskAction } from "./components/Subtasks";
import { TaskViewControls } from "./components/TaskViewControls";
import { WorkspacePanel } from "./components/Workspaces";
import type { ScheduleAction } from "./data/scheduling-repository";
import type { Backup, BackupPayload } from "./data/backup-format";
import { calendarDays, DISABLED_SCHEDULE, emptyScheduling, monthStart, projectSchedule, shiftDay } from "./scheduling";
import { Dashboard, GlobalSearch } from "./components/Dashboard";
import { addDays, dashboardStats, dueDate, smartGroup, useLocalDay, type SmartScope } from "./smart-views";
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
import { respondToRestoreCheck, verifyRestoreClients } from "./restore-clients";
import { emptyWorkspaces, inTaskScope, projectCounts, workspaceHref, type Assignment, type TaskScope, type WorkspaceAction, type Workspaces } from "./workspaces";

const STORAGE_KEY = "items";
const LEGACY_RESTORE_EPOCH_KEY = "todopwa:legacy-workspace-generation:v1";
type EditSnapshot = {
  task: Task;
  creating: boolean;
  details: TaskDetails | undefined;
  links: string | undefined;
  assignment: Assignment | undefined;
  futureDue: boolean;
  source?: IndexedTask | undefined;
  occurrenceId?: string | undefined;
  revision: number | null;
  authority: string | null;
  generation: number;
  workspaceEpoch: string;
};
const LazyStorageMigrationPanel = lazy(() =>
  import("./components/StorageMigrationPanel").then((module) => ({
    default: module.StorageMigrationPanel,
  }))
);
const LazyInsights = lazy(() => import("./components/Insights"));
const LazySettings = lazy(() => import("./components/Settings"));
const LazyLegacyInsights = lazy(() => import("./components/Insights").then((module) => ({ default: module.LegacyInsights })));
const LazyCalendar = lazy(() => import("./components/Calendar"));
const LazyDueReminders = lazy(() => import("./components/DueReminders").then((module) => ({ default: module.DueReminders })));
const LazyTaskSchedule = lazy(() => import("./components/TaskSchedule").then((module) => ({ default: module.TaskSchedule })));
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
const readDestination = () => {
  const value = window.location.hash.replace(/^#\/?/, "");
  const drill = /^(today)\/(overdue|due)$/.exec(value);
  if (drill && (drill[2] === "overdue" || drill[2] === "due")) return { root: "today" as const, selection: null, segment: drill[2] };
  if (value === "dashboard/active") return { root: "dashboard" as const, selection: null, segment: "active" as const };
  if (value === "dashboard/all") return { root: "dashboard" as const, selection: null, segment: "all" as const };
  const category = /^dashboard\/category\/([^/]+)$/.exec(value)?.[1];
  if (category) {
    try { return { root: "dashboard" as const, selection: null, category: decodeURIComponent(category) }; }
    catch { return { root: "dashboard" as const, selection: null }; }
  }
  const match = /^projects\/(project|list)\/([^/]+)$/.exec(value);
  if (match?.[1] && match[2]) {
    try { return { root: "projects" as const, selection: { kind: match[1], id: decodeURIComponent(match[2]) } }; }
    catch { return { root: "projects" as const, selection: null }; }
  }
  return { root: destinationIds.has(value) ? value as Destination : "dashboard" as const, selection: null };
};

const App = ({ runtime: suppliedRuntime, loadRuntime }: AppProps): ReactElement => {
  useEffect(() => {
    navigator.serviceWorker?.addEventListener("message", respondToRestoreCheck);
    return () => navigator.serviceWorker?.removeEventListener("message", respondToRestoreCheck);
  }, []);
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
  const [legacyEpoch, setLegacyEpoch] = useState(() => {
    try { return window.localStorage.getItem(LEGACY_RESTORE_EPOCH_KEY) ?? ""; }
    catch { return ""; }
  });
  const [workspaceEpoch, setWorkspaceEpoch] = useState("");
  const [indexedItems, setIndexedItems] = useState<IndexedTask[]>([]);
  const [observedWorkspaces, setWorkspaces] = useState<Workspaces | null>(null);
  const workspaces = observedWorkspaces ?? emptyWorkspaces;
  const [observedScheduling, setScheduling] = useState<typeof emptyScheduling | null>(null);
  const scheduling = observedScheduling ?? emptyScheduling;
  const projectedSchedule = useMemo(() => projectSchedule(indexedItems, scheduling), [indexedItems, scheduling]);
  const counts = useMemo(() => projectCounts(projectedSchedule.rows), [projectedSchedule.rows]);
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
  const [filters, setFilters] = useState(() => ({ ...emptyFilters, category: readDestination().category ?? "" }));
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
  const [route, setDestination] = useState(readDestination);
  const destination = route.root;
  const [searchOpen, setSearchOpen] = useState(false);
  const today = useLocalDay();
  const insightsData = useMemo(() => ({ tasks: indexedItems, subtasks, workspaces, tags: tagSnapshot, scheduling }),
    [indexedItems, subtasks, workspaces, tagSnapshot, scheduling]);
  const [calendarSelection, setCalendarSelection] = useState("");
  const calendarDay = calendarSelection || today;
  const [calendarProject, setCalendarProject] = useState("");
  const [calendarList, setCalendarList] = useState("");
  const [theme, setTheme] = useTheme();
  const mutationPending = useRef(false);
  const calendarMonth = destination === "calendar" ? monthStart(calendarDay) : "";
  const generationKey = useMemo(() => {
    const tasks = new Map(indexedItems.map((item) => [item.id, item]));
    return scheduling.rules.filter((rule) => rule.endsAt !== DISABLED_SCHEDULE).map(({ id, taskId, revision }) => {
      const task = tasks.get(taskId);
      return `${id}/${revision}/${task?.dueAt ?? ""}/${task?.status ?? ""}`;
    }).join("|");
  }, [scheduling.rules, indexedItems]);

  useEffect(() => {
    if (mode.phase !== "indexeddb-active" || restoring || !runtime?.adapter.scheduling) return;
    return runtime.adapter.scheduling.observe(setScheduling, (error) => setStorageWarning(`Schedule could not be loaded. ${error.message}`));
  }, [mode.phase, restoring, runtime]);

  useEffect(() => {
    const scheduler = runtime?.adapter.scheduling;
    if (!scheduler || !runtime || !navigator.locks || !generationKey || restoring || mode.phase !== "indexeddb-active") return;
    const cancel = new AbortController();
    void navigator.locks.request(STORAGE_AUTHORITY_LOCK, { signal: cancel.signal }, async () => {
      const verified = await restoreStorageMode(stateStorage, runtime.verifyActivation);
      if (cancel.signal.aborted || verified.phase !== "indexeddb-active" || verified.fingerprint !== mode.fingerprint) return;
      await scheduler.generate(shiftDay(today, -7), shiftDay(today, 35));
      if (calendarMonth && !cancel.signal.aborted) {
        const days = calendarDays(calendarMonth, "month");
        const first = days[0], last = days.at(-1);
        if (first && last) await scheduler.generate(first, last);
      }
    }).catch((error: unknown) => {
      if (!cancel.signal.aborted) setStorageWarning(`Occurrences could not be generated. ${errorMessage(error)}`);
    });
    return () => cancel.abort();
  }, [calendarMonth, today, generationKey, mode.phase, mode.fingerprint, restoring, runtime, stateStorage]);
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
      if (event.key === LEGACY_RESTORE_EPOCH_KEY || event.key === null) {
        try { setLegacyEpoch(window.localStorage.getItem(LEGACY_RESTORE_EPOCH_KEY) ?? ""); }
        catch { setStorageWarning("Legacy workspace generation could not be read."); }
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
    }, setTagSnapshot, setSubtasks, setWorkspaces, setWorkspaceEpoch);
  }, [mode.phase, restoring, runtime]);

  useEffect(() => { submissionPending.current = false; }, [text]);

  useEffect(() => {
    const updateDestination = (): void => {
      if (window.location.hash === "#main-content") return;
      const next = readDestination();
      setDestination(next);
      setFilters({ ...emptyFilters, category: next.category ?? "" });
      setQuery("");
    };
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
    const result = await withStorageAuthority(navigator.locks, async () => {
      if (mode.phase === "indexeddb-active" && runtime?.adapter.workspaceEpoch &&
          await runtime.adapter.workspaceEpoch() !== workspaceEpoch) throw new Error("The workspace was replaced. Review the current workspace before retrying.");
      if (mode.phase === "legacy" && (window.localStorage.getItem(LEGACY_RESTORE_EPOCH_KEY) ?? "") !== legacyEpoch) {
        throw new Error("The legacy workspace was replaced. Review the current tasks before retrying.");
      }
      return operation();
    });
    if (result.status === "completed") return result.value;
    if (result.status === "failed") throw result.error;
    throw new Error(result.status === "busy" ? "Task storage is busy in another tab. Try again after it finishes." : "This browser cannot coordinate task storage. Changes are disabled.");
  };

  const backupSnapshot = () => coordinated(async (): Promise<{ payload: BackupPayload; token: string }> => {
    const verified = await restoreStorageMode(stateStorage, runtime?.verifyActivation ?? (async () => ({ valid: false, message: "Storage runtime unavailable." })));
    if (verified.phase !== mode.phase || verified.fingerprint !== mode.fingerprint) throw new Error("Storage authority changed. Review Settings before retrying.");
    if (verified.phase === "legacy") {
      const source = loadStoredItems();
      if (!source.canPersist) throw new Error("Legacy tasks could not be read safely.");
      return { payload: { mode: "legacy", data: source.items },
        token: JSON.stringify([legacyEpoch, window.localStorage.getItem(STORAGE_KEY)]) };
    }
    if (verified.phase !== "indexeddb-active" || !runtime?.backup) throw new Error("Verified IndexedDB storage is unavailable.");
    const { payload, epoch } = await (await runtime.backup()).snapshot();
    const { snapshotFingerprint } = await import("./data/backup-format");
    return { payload, token: epoch + ":" + await snapshotFingerprint(payload) };
  });

  const replaceWorkspace = (backup: Backup, expected: string) => coordinated(async () => {
    await verifyRestoreClients();
    const verify = () => restoreStorageMode(stateStorage, runtime?.verifyActivation ?? (async () => ({ valid: false, message: "Storage runtime unavailable." })));
    const verified = await verify();
    if (verified.phase !== mode.phase || verified.fingerprint !== mode.fingerprint) throw new Error("Storage authority changed. Inspect the file again.");
    if (backup.mode === "legacy" && verified.phase === "legacy") {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (JSON.stringify([legacyEpoch, raw]) !== expected) throw new Error("The workspace changed after inspection. Select the backup again.");
      const epoch = crypto.randomUUID();
      // Fence old editors before replacing the one authoritative legacy value.
      window.localStorage.setItem(LEGACY_RESTORE_EPOCH_KEY, epoch);
      setLegacyEpoch(epoch);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(backup.data));
      setLegacyItems(backup.data);
      return;
    }
    if (backup.mode !== "indexeddb" || verified.phase !== "indexeddb-active" || !runtime?.backup) {
      throw new Error("The backup and destination require the same verified storage mode.");
    }
    await (await runtime.backup()).replace(backup, expected, async () => {
      const current = await verify();
      return current.phase === "indexeddb-active" && current.fingerprint === verified.fingerprint;
    });
  });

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
    void runIndexedAction(() => destination === "calendar" ? runtime.adapter.create(title,
      defaultList ? { listId: defaultList.id, categoryId: null } : undefined, calendarDay) :
      destination === "today" ? runtime.adapter.create(title, undefined, localCalendarDate(new Date())) :
      defaultList ? runtime.adapter.create(title, { listId: defaultList.id, categoryId: null }) : runtime.adapter.create(title),
      `Added ${title}`, "Task could not be added. Please try again.").then((saved) => {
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
  const rich = mode.phase === "indexeddb-active";
  const selectionId = route.selection?.id;
  const selectionKind = route.selection?.kind;
  const project = selectionId && selectionKind === "project" ? workspaces.projects.find(({ id }) => id === selectionId) : undefined;
  const list = selectionId && selectionKind === "list" ? workspaces.lists.find(({ id }) => id === selectionId) : undefined;
  const listProject = workspaces.projects.find(({ id }) => id === list?.projectId);
  const defaultList = list ?? (destination === "calendar" ? workspaces.lists.find(({ id, projectId }) =>
    calendarList ? id === calendarList : !!calendarProject && projectId === calendarProject) :
    project ? workspaces.lists.find(({ projectId }) => projectId === project.id) : undefined);
  const segment = route.segment;
  const archived = useMemo(() => new Set(workspaces.projects.filter(({ archivedAt }) => !!archivedAt).map(({ id }) => id)), [workspaces.projects]);
  const stats = useMemo(() => dashboardStats(projectedSchedule.rows, today, archived), [projectedSchedule.rows, today, archived]);
  const smart = useMemo<SmartScope | undefined>(() => {
    if (!rich || (destination !== "today" && destination !== "upcoming" && destination !== "completed")) return undefined;
    return { kind: destination, day: today, ...(segment === "overdue" || segment === "due" ? { segment } : {}) };
  }, [rich, destination, today, segment]);
  const scope = useMemo<TaskScope | undefined>(() => {
    if (smart) return { kind: "smart", view: smart };
    if (destination === "inbox") return { kind: "inbox" };
    if (selectionId && (selectionKind === "list" || selectionKind === "project")) return { kind: selectionKind, id: selectionId };
    return undefined;
  }, [destination, selectionKind, selectionId, smart]);
  const calendarTasks = useMemo(() => destination === "calendar" ? projectedSchedule.rows.filter((task) =>
    (!task.projectId || !archived.has(task.projectId)) && (!calendarProject || task.projectId === calendarProject) &&
    (!calendarList || task.listId === (calendarList === "inbox" ? null : calendarList))) : [],
  [archived, calendarList, calendarProject, destination, projectedSchedule.rows]);
  const taskDestination = destination !== "insights" && destination !== "settings";
  const scopedItems = useMemo(() => taskDestination ? (destination === "calendar" ? calendarTasks : projectedSchedule.rows).filter((task) =>
    (destination !== "calendar" || dueDate(task) === calendarDay) && inTaskScope(task, scope, archived) &&
    (segment !== "active" || (task.status === "active" && (!task.projectId || !archived.has(task.projectId))))) : [],
    [taskDestination, projectedSchedule.rows, calendarTasks, calendarDay, destination, scope, archived, segment]);
  const indexedListItems = useMemo(() => scopedItems.map(({ id, status, title }) =>
    ({ id, checked: status === "completed", title })), [scopedItems]);
  const editable = !!navigator.locks && !restoring && (mode.phase === "legacy" || rich);
  const legacyVisible = useMemo(() => taskDestination ? legacyItems.filter((task) => destination === "completed" ? task.checked :
    segment !== "active" || !task.checked) : [], [legacyItems, destination, segment, taskDestination]);
  const visibleItems = rich ? indexedListItems : legacyVisible;
  const allowedFilters = useMemo(() => rich ? { ...filters, category: filters.category === "none" ||
    workspaces.categories.some(({ id }) => id === filters.category) ? filters.category : "" } :
    { ...emptyFilters, status: filters.status }, [rich, filters, workspaces.categories]);
  const supportedSort = rich ? (preferredSort === "completed" && destination !== "completed" ? "manual" : preferredSort) :
    legacySorts.includes(preferredSort) ? preferredSort : "manual";
  const sort = rich && supportedSort === "manual" ?
    destination === "completed" ? "completed" : destination === "upcoming" ? "due" : "manual" : supportedSort;
  const filteredView = hasFilters(allowedFilters) || searchTerms(query).length > 0;
  const allTaskActions = !segment || segment === "all";
  const dashboardPreview = destination === "dashboard" && !segment && !filteredView && visibleItems.length > 40;
  const scopedSchedule = useMemo(() => taskDestination && (scopedItems.some(({ id }) => projectedSchedule.projected.has(id)) ||
    indexedItems.some((task) => projectedSchedule.rules.has(task.id) && inTaskScope(task, scope, archived))),
    [taskDestination, scopedItems, projectedSchedule, indexedItems, scope, archived]);
  const canMove = !scopedSchedule && destination !== "calendar" && !dashboardPreview && !filteredView && sort === "manual" && scope?.kind !== "project" && !smart &&
    allTaskActions && destination !== "completed";
  const displayDetails = useMemo(() => {
    if (!projectedSchedule.projected.size) return indexedDetails;
    const details = new Map(indexedDetails);
    for (const [id, value] of projectedSchedule.projected) {
      const parent = indexedDetails.get(value.taskId);
      if (parent) details.set(id, { ...parent, dueDate: value.scheduledFor.slice(0, 10) });
    }
    return details;
  }, [indexedDetails, projectedSchedule.projected]);
  const displaySubtasks = useMemo(() => {
    if (!projectedSchedule.projected.size) return subtasksByParent;
    const children = new Map(subtasksByParent);
    for (const [id, value] of projectedSchedule.projected) {
      const siblings = subtasksByParent.get(value.taskId);
      if (siblings) children.set(id, siblings);
    }
    return children;
  }, [subtasksByParent, projectedSchedule.projected]);
  const taskIndex = useMemo(() => indexTasks(visibleItems, rich ? displayDetails : undefined, scopedItems, displaySubtasks),
    [visibleItems, rich, displayDetails, scopedItems, displaySubtasks]);
  const grouped = useMemo(() => {
    const groups = new Map<string, ReturnType<typeof smartGroup>>();
    const dates = new Map<string, string>();
    if (smart && smart.kind !== "completed") for (const task of scopedItems) {
      groups.set(task.id, smartGroup(task, smart));
      dates.set(task.id, dueDate(task));
    }
    return { groups, dates, labels: new Map(Array.from(groups, ([id, group]) => [id, group.label])) };
  }, [smart, scopedItems]);
  const results = useMemo(() => {
    const items = organizeTasks(taskIndex, query, allowedFilters, sort, today);
    if (grouped.groups.size) items.sort((a, b) => (grouped.groups.get(a.id)?.rank ?? 0) - (grouped.groups.get(b.id)?.rank ?? 0) ||
      (destination === "upcoming" ? (grouped.dates.get(a.id) ?? "").localeCompare(grouped.dates.get(b.id) ?? "") : 0));
    return items;
  }, [taskIndex, query, allowedFilters, sort, today, grouped, destination]);
  const searchIndex = useMemo(() => searchOpen ? indexTasks(rich ? indexedItems.map((task) =>
    ({ id: task.id, title: task.title, checked: task.status === "completed" })) : legacyItems,
  rich ? indexedDetails : undefined, indexedItems, subtasksByParent) : [], [searchOpen, rich, indexedItems, legacyItems, indexedDetails, subtasksByParent]);
  const taskContexts = useMemo(() => {
    if (!rich) return undefined;
    const projects = new Map(workspaces.projects.map(({ id, name }) => [id, name]));
    const lists = new Map(workspaces.lists.map(({ id, name }) => [id, name]));
    return new Map(scopedItems.map((task) => [task.id, [
      task.listId ? [task.projectId ? projects.get(task.projectId) : undefined, lists.get(task.listId)].filter(Boolean).join(" / ") : "Inbox",
      projectedSchedule.projected.has(task.id) ? "Repeating occurrence" : "",
    ].filter(Boolean).join(" · ")]));
  }, [rich, workspaces.projects, workspaces.lists, scopedItems, projectedSchedule.projected]);
  const changeSort = (value: Sort) => {
    setPreferredSort(value);
    try { localStorage.setItem(SORT_KEY, value); } catch { /* The current view still works. */ }
  };
  const editorUnavailable = !!editor && (!editable || editor.generation !== authorityGeneration ||
    editor.workspaceEpoch !== (editor.revision === null ? legacyEpoch : workspaceEpoch) ||
    (editor.revision === null ? mode.phase !== "legacy" : mode.phase !== "indexeddb-active"));

  const openEditor = (task: Task | null): void => {
    if (!editable || mutationPending.current) return;
    try {
      const indexed = mode.phase === "indexeddb-active";
      const occurrence = task && projectedSchedule.projected.get(task.id);
      const indexedTask = indexed && task ? indexedItems.find(({ id }) => id === (occurrence ? occurrence.taskId : task.id)) : undefined;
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
        task: indexedTask ? { id: indexedTask.id, title: indexedTask.title, checked: indexedTask.status === "completed" } :
          task ?? { id: "", title: text, checked: false },
        source: indexedTask,
        occurrenceId: occurrence ? occurrence.id : undefined,
        creating: task === null,
        revision: indexed ? indexedTask?.revision ?? 0 : null,
        details: indexedTask ? indexedDetails.get(indexedTask.id) : indexed ?
          { ...emptyDetails, dueDate: destination === "calendar" ? calendarDay : destination === "today" ? today :
            destination === "upcoming" ? addDays(today, 1) : "" } : undefined,
        links: indexedTask ? linkVersions(tagSnapshot.links, indexedTask.id) : undefined,
        assignment: indexed ? { listId: indexedTask ? indexedTask.listId ?? null : defaultList?.id ?? null, categoryId: indexedTask?.categoryId ?? null } : undefined,
        futureDue: !task && destination === "upcoming",
        authority,
        generation: authorityGeneration,
        workspaceEpoch: indexed ? workspaceEpoch : legacyEpoch,
      });
    } catch {
      setStorageWarning("Storage mode could not be checked. Try again before editing.");
    }
  };

  const editorHasAuthority = (): boolean => !!editor && !editorUnavailable &&
    editor.workspaceEpoch === (editor.revision === null ? legacyEpoch : workspaceEpoch) &&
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
      const assignment = { listId: task.listId, categoryId: task.categoryId };
      setEditor({ ...editor, source: task, task: { id: task.id, title: task.title, checked: task.status === "completed" }, revision: task.revision,
        assignment,
        details: taskDetails(task, tagsByTask(snapshot).get(task.id) ?? []), links: linkVersions(snapshot.links, task.id) });
      return { ok: true, assignment };
    }
    return { ok: true };
  };

  const saveEditLocked = async (title: string, details?: TaskDetails, assignment?: Assignment): Promise<EditResult> => {
    if (!editor || !editorHasAuthority()) return authorityError;
    const assignmentChanged = JSON.stringify(assignment) !== JSON.stringify(editor.assignment);
    const detailsChanged = assignmentChanged || JSON.stringify(details) !== JSON.stringify(editor.details);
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
          if (editor.futureDue && details.dueDate <= localCalendarDate(new Date())) return { ok: false, message: "Choose a future due date for an upcoming task." };
          if (assignment?.listId || assignment?.categoryId) await runtime.adapter.createDetailed(title, details, assignment);
          else await runtime.adapter.createDetailed(title, details);
          setText((current) => current === editor.task.title ? "" : current);
        } else if (detailsChanged && details && editor.links !== undefined) {
          await runtime.adapter.saveDetails(editor.task.id, editor.revision, editor.links, title, details, assignmentChanged ? assignment : undefined);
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
  const saveEdit = (title: string, details?: TaskDetails, assignment?: Assignment): Promise<EditResult> =>
    coordinated(() => saveEditLocked(title, details, assignment)).catch((error: unknown) => ({ ok: false, message: errorMessage(error) }));

  const performWorkspace = async (action: WorkspaceAction): Promise<string | null> => {
    if (!runtime || mutationPending.current) return "Task storage is busy. Try again.";
    mutationPending.current = true;
    setAnnouncement("");
    try {
      await coordinated(async () => {
        const verified = await restoreStorageMode(stateStorage, runtime.verifyActivation);
        if (verified.phase !== "indexeddb-active" || verified.fingerprint !== mode.fingerprint) {
          throw new Error("Storage mode changed. Reopen this view.");
        }
        await runtime.adapter.workspace(action);
      });
      setAnnouncement(action.type === "archive" ? (action.project.archivedAt ? "Project restored." : "Project archived.") :
        action.type === "delete" ? `${action.record.name} deleted.` : action.type === "move" ? "Workspace order saved." : `${action.fields.name} saved.`);
      if (action.type === "delete" && action.record.id === selectionId) window.location.hash = "#/projects";
      return null;
    } catch (error) {
      return isStorageConflict(error) ? "This workspace changed in another tab. Reopen the editor to review the latest version." : errorMessage(error);
    } finally { mutationPending.current = false; }
  };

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
      void runIndexedAction(() => runtime.adapter.moveTask(scopedItems, index, direction, scope), success, "Task order could not be saved. Try again.");
    } else if (!rich) {
      void mutateLegacy((current) => {
        if (JSON.stringify(current) !== JSON.stringify(legacyItems)) throw new Error("Task order changed in another tab. Try again.");
        return moveItem(current, index, direction);
      }, success);
    }
  };

  const deleteItem = (id: string): void => {
    const item = visibleItems.find((candidate) => candidate.id === id);
    const occurrence = projectedSchedule.projected.get(id);
    if (occurrence && runtime && !occurrence.completedAt) {
      void runIndexedAction(() => runtime.adapter.scheduling.apply({ type: "occurrence", occurrence, operation: "skip" }),
        "Occurrence skipped.", "Could not skip this occurrence. Try again.");
      return;
    }
    if (mode.phase === "legacy") {
      if (item) void mutateLegacy((items) => {
        const latest = uniqueLegacyTask(items, id);
        if (!latest || latest.title !== item.title || latest.checked !== item.checked) throw new Error("This task changed in another tab.");
        return items.filter((task) => task.id !== id);
      }, `Deleted ${item.title}`);
      return;
    }
    const task = indexedItems.find((item) => item.id === id);
    const rule = projectedSchedule.rules.get(id);
    if (rule && !window.confirm("Delete this task and its saved occurrences and reminders?")) return;
    if (task && runtime) void runIndexedAction(() => rule ? runtime.adapter.delete(task, rule) : runtime.adapter.delete(task),
      `Deleted ${task.title}`, "Task could not be deleted. Please try again.");
  };

  const checkedItem = (id: string): void => {
    const item = visibleItems.find((candidate) => candidate.id === id);
    const occurrence = projectedSchedule.projected.get(id);
    if (occurrence && runtime) {
      const operation = occurrence.completedAt ? "reopen" : "complete";
      void runIndexedAction(() => runtime.adapter.scheduling.apply({ type: "occurrence", occurrence, operation }),
        occurrence.completedAt ? "Occurrence reopened." : "Occurrence completed.", "Could not update this occurrence. Try again.");
      return;
    }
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
    const label = scope?.kind === "smart" ? "Today" : scope ? project?.name ?? list?.name ?? "Inbox" : null;
    if (mutationPending.current || !window.confirm(label ? `Clear all tasks in ${label}?` : "Clear all tasks? This cannot be undone.")) return;
    if (mode.phase === "legacy") void mutateLegacy((items) => {
      if (JSON.stringify(items) !== JSON.stringify(legacyItems)) throw new Error("The task list changed in another tab. Review it before clearing.");
      return [];
    }, "Cleared all tasks");
    else if (runtime) void runIndexedAction(() => scope ? runtime.adapter.clear(scopedItems, scope) : runtime.adapter.clear(indexedItems),
      label ? `Cleared all tasks in ${label}` : "Cleared all tasks", "Tasks could not be cleared. Please try again.");
  };

  const performSchedule = async (action: ScheduleAction): Promise<string | null> => {
    if (!runtime?.adapter.scheduling || mutationPending.current) return "Task storage is busy. Try again.";
    mutationPending.current = true;
    try {
      await coordinated(async () => {
        const verified = await restoreStorageMode(stateStorage, runtime.verifyActivation);
        if (verified.phase !== "indexeddb-active" || verified.fingerprint !== mode.fingerprint) {
          throw new Error("Storage mode changed. Reopen this view.");
        }
        await runtime.adapter.scheduling.apply(action);
      });
      return null;
    } catch (error) { return errorMessage(error); }
    finally { mutationPending.current = false; }
  };

  const updateReady = useSyncExternalStore(subscribeToUpdate, isUpdateReady);
  const pageTitle = segment === "overdue" ? "Overdue" : segment === "due" ? "Due today" : segment === "active" ? "Active tasks" :
    segment === "all" ? "All tasks" : project?.name ?? list?.name ?? destinations.find(([id]) => id === destination)?.[1] ?? "Dashboard";
  const hasSelectedTasks = destination !== "projects" || !!project || !!list;
  const workspaceEditable = !project?.archivedAt && !listProject?.archivedAt;
  const dateViewUnavailable = !rich && (destination === "calendar" || destination === "upcoming" || segment === "due" || segment === "overdue");
  const calendarTargetAvailable = destination !== "calendar" || (!calendarProject && !calendarList) || calendarList === "inbox" || !!defaultList;
  const allowQuickAdd = destination !== "completed" && destination !== "upcoming" && allTaskActions && calendarTargetAvailable && (!project || !!defaultList);
  const allowDetails = rich && destination !== "completed" && allTaskActions && calendarTargetAvailable && (!project || !!defaultList);
  const allowClear = !scopedSchedule && destination !== "calendar" && !dashboardPreview && !filteredView &&
    allTaskActions && destination !== "completed" && destination !== "upcoming";
  const displayedTasks = dashboardPreview ? results.slice(0, 40) : results;
  const editorOccurrence = editor?.occurrenceId ? scheduling.occurrences.find(({ id }) => id === editor.occurrenceId) : undefined;
  const editorSource = editor?.source;
  const editorSchedule = editorSource && runtime?.adapter.scheduling ? (disabled: boolean, onBusy: (busy: boolean) => void) =>
    <Suspense fallback={<p role="status">Loading schedule controls…</p>}>
    <LazyTaskSchedule task={editorSource} rule={projectedSchedule.rules.get(editorSource.id)} occurrence={editorOccurrence}
      next={scheduling.occurrences.filter((row) => row.taskId === editorSource.id && projectedSchedule.projected.has(row.id) &&
        !row.completedAt && row.scheduledFor.slice(0, 10) >= today).map(({ scheduledFor }) => scheduledFor.slice(0, 10)).sort()[0]}
      reminder={scheduling.reminders.find((row) => row.taskId === editorSource.id && row.status !== "cancelled" &&
        row.occurrenceId === (editorOccurrence?.id ?? null))}
      disabled={disabled} onAction={performSchedule} onBusy={onBusy} />
    </Suspense> : undefined;
  const navigation = (onNavigate?: () => void) => rich && <details className="workspace-nav"><summary>Project lists</summary>
    <ul>{workspaces.projects.filter(({ archivedAt }) => !archivedAt).map((item) => <li key={item.id}>
      <a href={workspaceHref("project", item.id)} onClick={onNavigate} aria-current={selectionId === item.id ? "page" : undefined}>{item.name}</a>
      <ul>{workspaces.lists.filter(({ projectId }) => projectId === item.id).map((entry) => <li key={entry.id}>
        <a href={workspaceHref("list", entry.id)} onClick={onNavigate} aria-current={selectionId === entry.id ? "page" : undefined}>{entry.name}</a>
      </li>)}</ul>
    </li>)}</ul>
  </details>;

  return (
    <AppShell active={destination} title={pageTitle} theme={theme} onThemeChange={setTheme} organization={navigation}
      onSearch={editable ? () => setSearchOpen(true) : undefined}>
      <Hero />
      <div aria-live="polite">
        {updateReady && <p className="notice">A Todo update is ready. Finish your work, then close all Todo tabs and app windows before reopening Todo.</p>}
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
      {rich && editable && scheduling.reminders.some(({ status }) => status === "pending") && <Suspense fallback={null}>
        <LazyDueReminders reminders={scheduling.reminders} tasks={indexedItems}
          occurrences={projectedSchedule.projected} onAction={performSchedule} />
      </Suspense>}
      {destination === "settings" ? (
        <DynamicImportBoundary fallback="Settings could not be loaded. Reload before trying again.">
          <Suspense fallback={<p role="status">Loading settings…</p>}>
            <LazySettings mode={mode.phase} available={!restoring && !!navigator.locks && (rich || mode.phase === "legacy")}
              theme={theme} onTheme={setTheme} onSnapshot={backupSnapshot} onRestore={replaceWorkspace}
              size={rich ? indexedItems.length : legacyItems.length} />
          </Suspense>
        </DynamicImportBoundary>
      ) : destination === "insights" ? (
        <>
          {storageWarning && <p role="alert" className="notice notice-error">{storageWarning}</p>}
          <DynamicImportBoundary fallback="Insights could not be loaded. Reload before retrying.">
            <Suspense fallback={<p role="status">Loading insights…</p>}>
              {mode.phase === "legacy" && !storageWarning ? <LazyLegacyInsights tasks={legacyItems} /> :
                rich && !restoring && observedWorkspaces && (observedScheduling || !runtime?.adapter.scheduling)
                  ? <LazyInsights data={insightsData} />
                  : <p role="status">{restoring || (rich && !storageWarning) ? "Verifying local records…" :
                    <>Insights are unavailable until storage is ready. <a href="#/today">Review storage</a></>}</p>}
            </Suspense>
          </DynamicImportBoundary>
        </>
      ) : (
        <div className="today-view">
          {destination === "today" && <section className="welcome-block" aria-labelledby="today-heading">
            <p className="eyebrow">Your local workspace</p>
            <h2 id="today-heading">Make today count.</h2>
            <p>Keep the list short, make the next action clear, and enjoy the momentum.</p>
          </section>}
          {destination === "dashboard" && !segment && editable &&
            <Dashboard day={today} stats={stats} rich={rich} legacy={legacyItems} workspaces={workspaces} counts={counts}
              occurrences={projectedSchedule.projected} onEdit={openEditor} />}
          {dateViewUnavailable && <p className="notice">{destination === "calendar"
            ? "Upgrade local storage to use the calendar, repetition, and reminders."
            : "Upgrade local storage to schedule tasks and see this due-date view."}</p>}
          {!rich && destination === "today" && !segment && <p>Today shows your saved tasks. The storage upgrade enables due-date groups.</p>}
          {storageWarning && <p role="alert" className="notice notice-error">{storageWarning}</p>}
          {unsavedTitle && mode.phase === "legacy" && <p className="notice">Unsaved task draft: <strong>{unsavedTitle}</strong></p>}
          {waiting || restoring || runtimeLoading ? (
            <p role="status" className="notice">{waiting ? "Storage is busy in another tab. Finish or cancel the operation there." : "Verifying which local task store is authoritative…"}</p>
          ) : !navigator.locks && mode.phase === "legacy" ? (
            <p role="status" className="notice">This browser cannot coordinate task storage. Saved tasks are read-only.</p>
          ) : mode.phase === "legacy" ? (
            <aside className="storage-card" aria-labelledby="storage-upgrade-title">
              <div><p className="eyebrow">Optional upgrade</p><h2 id="storage-upgrade-title">Stronger offline storage</h2></div>
              <p>Projects, lists, categories, and rich task details require this optional storage upgrade. Nothing is imported or activated automatically.</p>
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
          {destination === "projects" && rich && editable && (route.selection && !project && !list
            ? <p role="status">{observedWorkspaces ? <>This workspace is unavailable. <a href="#/projects">Back to Projects</a></> : "Loading workspaces…"}</p>
            : workspaceEditable || project ? <WorkspacePanel key={workspaceEpoch + (selectionId ?? "all")} data={workspaces} counts={counts}
              project={project} list={list} onAction={performWorkspace} />
            : <p>This list belongs to an archived project. {listProject && <a href={workspaceHref("project", listProject.id)}>Open project</a>}</p>)}
          {destination === "calendar" && rich && editable && <Suspense fallback={<p role="status">Loading calendar…</p>}>
            <LazyCalendar selected={calendarDay} today={today} onDay={setCalendarSelection} tasks={calendarTasks}
              workspaces={workspaces} projectId={calendarProject} listId={calendarList}
              series={indexedItems.filter((task) => {
                const rule = projectedSchedule.rules.get(task.id);
                return rule && (!task.projectId || !archived.has(task.projectId));
              })} onSeries={(task) => openEditor({ id: task.id, title: task.title, checked: task.status === "completed" })}
              onProject={(id) => { setCalendarProject(id); setCalendarList(""); }} onList={setCalendarList} />
          </Suspense>}
          {destination === "calendar" && rich && !calendarTargetAvailable && <p>Choose an available list to add a task in this calendar filter.</p>}
          {editable && hasSelectedTasks && workspaceEditable && !dateViewUnavailable && (
            <>
              {project && <p>{defaultList ? `Quick-add sends tasks to ${defaultList.name}.` : "Create a list to start adding tasks to this project."}</p>}
              {allowQuickAdd && rich && destination === "today" && <p>Quick-add sets today’s due date.</p>}
              {allowQuickAdd && <form aria-label="Add task form" className="quick-add" onSubmit={mode.phase === "legacy" ? submitLegacyTask : submitIndexedTask}>
                <label htmlFor="new-task" className="sr-only">Add a task</label>
                <span aria-hidden="true">＋</span>
                <input id="new-task" type="text" name="text" placeholder="Enter your tasks" autoComplete="off" value={text} onChange={(event: ChangeEvent<HTMLInputElement>) => setText(event.target.value)} />
                <button type="submit" className="primary-button" disabled={!text.trim()}>
                  <span className="quick-add-label">Add task</span><span className="quick-add-icon" aria-hidden="true">+</span>
                </button>
              </form>}
              {allowDetails && <button type="button" className="secondary-button detailed-add" onClick={() => openEditor(null)}>Add task with details</button>}
              <TaskViewControls query={query} onQuery={setQuery} filters={allowedFilters} onFilters={setFilters}
                sort={sort} onSort={changeSort} rich={rich} tags={tagSnapshot.tags} categories={workspaces.categories}
                view={destination === "completed" || destination === "upcoming" ? destination : undefined} count={displayedTasks.length} />
              {dashboardPreview && <a className="secondary-button" href="#/dashboard/all">View all {results.length} tasks</a>}
              <List items={displayedTasks} editItem={openEditor} deleteItem={deleteItem} checkedItem={checkedItem} clearItems={clearItems}
                details={rich ? displayDetails : undefined} subtasks={rich ? displaySubtasks : undefined} occurrences={projectedSchedule.projected}
                groupLabels={grouped.labels} contexts={taskContexts} day={today}
                emptyMessage={destination === "completed" ? "Completed tasks will appear here. Reopen them whenever you need to." :
                  destination === "upcoming" ? "Add a task with a future due date to plan ahead." : undefined}
                hasTasks={visibleItems.length > 0} moveTask={canMove ? moveTask : undefined} showClear={allowClear} />
            </>
          )}
          {!editable && (waiting || !navigator.locks) && mode.phase === "legacy" && legacyItems.length > 0 && (
            <ul aria-label="Saved tasks">{legacyItems.map((task) => <li key={task.id}>{task.title} · {task.checked ? "Completed" : "Open"}</li>)}</ul>
          )}
          {recovery && recovery.conflicts.length > 0 && <p role="alert" className="notice notice-error">Migration conflicts were detected. No records were overwritten automatically.</p>}
        </div>
      )}
      {editor && <TaskEditor title={editor.task.title} completed={editor.task.checked} creating={editor.creating}
        details={editor.details} availableTags={tagSnapshot.tags} unavailable={editorUnavailable} assignment={editor.assignment} workspaces={workspaces}
        subtaskItems={editor.revision !== null && !editor.creating ? subtasksByParent.get(editor.task.id) ?? [] : undefined}
        onSubtask={performSubtask} extension={editorSchedule} onSave={saveEdit} onReview={reviewEdit} onClose={() => setEditor(null)} />}
      {searchOpen && <GlobalSearch index={searchIndex} workspaces={rich ? workspaces : emptyWorkspaces} onClose={() => setSearchOpen(false)}
        onCategory={(id) => {
          setSearchOpen(false);
          location.hash = `#/dashboard/category/${encodeURIComponent(id)}`;
          setFilters({ ...emptyFilters, category: id });
          setQuery("");
        }}
        onTask={({ item, record }) => {
          setSearchOpen(false);
          const listId = record?.listId;
          location.hash = listId && (!record?.projectId || !archived.has(record.projectId))
            ? workspaceHref("list", listId) : record && !listId ? "#/inbox" : "#/dashboard";
          openEditor(item);
        }} />}
    </AppShell>
  );
};

export default App;
