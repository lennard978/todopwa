import { useEffect, useRef, useState, type FormEvent } from "react";
import { BACKUP_LIMIT, countRecords, createBackup, inspectBackup, taskCsv, type Backup, type BackupPayload } from "../data/backup-format";
import type { StorageModePhase } from "../cutover/storage-mode";
import type { ThemePreference } from "../theme";

interface Snapshot { payload: BackupPayload; token: string }
interface Preview { file: string; backup: Backup; current: Record<string, number>; token: string }
interface Props {
  mode: StorageModePhase;
  available: boolean;
  size: number;
  theme: ThemePreference;
  onTheme: (theme: ThemePreference) => void;
  onSnapshot: () => Promise<Snapshot>;
  onRestore: (backup: Backup, expected: string) => Promise<void>;
}
const summaries: Record<string, string> = { tasks: "Tasks", subtasks: "Subtasks", projects: "Projects", lists: "Lists",
  categories: "Categories", tags: "Tags", taskTags: "Task-tag links", recurrenceRules: "Recurrence rules",
  taskOccurrences: "Occurrences", reminders: "Reminders", reminderDeliveries: "Reminder delivery records",
  activityEvents: "Activity records", preferences: "Preferences", deletionBatches: "Deletion batches" };
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
function readableError(error: unknown): string {
  if (!(error instanceof Error)) return "The operation could not be completed.";
  if (error.name === "ZodError") return "The backup contains a record that does not match the supported format.";
  if (error.name === "QuotaExceededError") return "Browser storage is full. Free up space before trying again.";
  if (["AbortError", "UnknownError", "InvalidStateError", "TransactionInactiveError"].includes(error.name)) {
    return "The browser could not finish the storage operation. Try again after the storage status has settled.";
  }
  return error.message;
}

function download(contents: string, kind: "json" | "csv", now: Date) {
  const url = URL.createObjectURL(new Blob([contents], { type: kind === "json" ? "application/json;charset=utf-8" : "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `todopwa-${kind === "json" ? "backup" : "tasks"}-${now.toISOString().slice(0, 10)}.${kind}`;
  document.body.append(anchor);
  try { anchor.click(); } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

function Durability() {
  const [persistent, setPersistent] = useState<boolean | null>(null);
  const [estimate, setEstimate] = useState<StorageEstimate | null>(null);
  const [notice, setNotice] = useState("");
  const [requesting, setRequesting] = useState(false);
  useEffect(() => {
    let active = true;
    void navigator.storage?.persisted?.().then((value) => { if (active) setPersistent(value); }).catch(() => undefined);
    void navigator.storage?.estimate?.().then((value) => { if (active) setEstimate(value); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  return <section className="dashboard-panel settings-panel" aria-labelledby="storage-durability">
    <h2 id="storage-durability">Browser storage</h2>
    <p>{persistent === null ? "Persistence status is unavailable." : persistent
      ? "The browser reports this site’s storage as persistent." : "The browser reports this site’s storage as best effort."}</p>
    {typeof estimate?.usage === "number" && typeof estimate.quota === "number" && <p>
      Site storage estimate: {(estimate.usage / 1024 ** 2).toFixed(2)} MiB used, {Math.round(estimate.quota / 1024 ** 2)} MiB quota.
    </p>}
    <p>Persistence can reduce automatic eviction. Clearing site data or removing the browser profile can still remove tasks. Keep periodic manual backups.</p>
    {!!navigator.storage?.persist && persistent !== true && <button type="button" className="secondary-button"
      disabled={requesting} onClick={() => {
        setRequesting(true);
        void navigator.storage.persist().then((value) => {
          setPersistent(value);
          setNotice(value ? "Persistent storage granted." : "Persistent storage was not granted. Local storage still works.");
        }).catch(() => setNotice("The browser could not complete the persistence request.")).finally(() => setRequesting(false));
      }}>Request persistent storage</button>}
    <p role="status">{notice}</p>
  </section>;
}

export default function Settings({ mode, theme, onTheme, onSnapshot, onRestore, available, size }: Props) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState("");
  const active = useRef(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [restoreAppearance, setRestoreAppearance] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const modeLabel = mode === "indexeddb-active" ? "IndexedDB" : mode === "legacy" ? "Legacy checklist" : "Storage verification or recovery required";
  const compatible = !!preview && ((mode === "indexeddb-active" && preview.backup.mode === "indexeddb") ||
    (mode === "legacy" && preview.backup.mode === "legacy"));

  async function run(label: string, action: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(label);
    setError("");
    setMessage("");
    try { await action(); }
    catch (failure) { setError(readableError(failure)); }
    finally { active.current = false; setBusy(""); }
  }
  const exportFile = (kind: "json" | "csv") => run("Preparing download…", async () => {
    const { payload } = await onSnapshot();
    const now = new Date();
    download(kind === "json" ? await createBackup(payload, theme, now) : taskCsv(payload), kind, now);
    setMessage(`${kind === "json" ? "Backup" : "CSV"} download requested. Check your browser’s downloads.`);
  });
  function close() {
    dialog.current?.close();
    opener.current?.focus();
  }
  function restore(event: FormEvent) {
    event.preventDefault();
    if (!preview || !confirmed || !compatible || !available) return;
    void run("Replacing workspace…", async () => {
      await onRestore(preview.backup, preview.token);
      if (restoreAppearance) onTheme(preview.backup.theme);
      close();
      setPreview(null);
      fileInput.current?.focus();
      setMessage("Workspace restored.");
    });
  }

  return <div className="settings-view">
    <section className="dashboard-panel settings-panel" aria-labelledby="settings-appearance">
      <h2 id="settings-appearance">Appearance</h2>
      <label>Workspace appearance<select value={theme} onChange={(event) => {
        const value = event.target.value;
        if (value === "system" || value === "light" || value === "dark") onTheme(value);
      }}>
        <option value="system">Follow system</option><option value="light">Light</option><option value="dark">Dark</option>
      </select></label>
    </section>
    <section className="dashboard-panel settings-panel" aria-labelledby="settings-backup">
      <h2 id="settings-backup">Backup and restore</h2>
      <p><strong>{modeLabel}</strong> · {size} current {size === 1 ? "task" : "tasks"}</p>
      {mode === "legacy" && <a href="#/today">Review the optional storage upgrade</a>}
      {!available && <p>Backup actions require a verified workspace and a browser that supports storage coordination. <a href="#/today">Review storage</a></p>}
      <p>JSON backups contain private workspace data in plain text. Store them securely. CSV is a spreadsheet export of current tasks.</p>
      <div className="button-row">
        <button type="button" className="primary-button" disabled={!available || !!busy} onClick={() => void exportFile("json")}>Create backup</button>
        <button type="button" className="secondary-button" disabled={!available || !!busy} onClick={() => void exportFile("csv")}>Export tasks as CSV</button>
      </div>
      <label>Inspect a backup file<input ref={fileInput} type="file" accept=".json,application/json" disabled={!available || !!busy}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          setPreview(null);
          if (!file) return;
          void run("Inspecting backup…", async () => {
            if (file.size > BACKUP_LIMIT) throw new Error("Choose a backup no larger than 32 MiB.");
            const input = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
            const backup = await inspectBackup(input);
            const { payload, token } = await onSnapshot();
            setPreview({ file: file.name, backup, current: countRecords(payload), token });
            setMessage("Backup validated. Review the contents before restoring.");
          });
        }} /></label>
      <p role="status">{busy || message}</p>
      {error && <p role="alert" className="notice notice-error">{error}</p>}
      {preview && <section aria-labelledby="backup-inspection">
        <h3 id="backup-inspection">Backup inspection</h3>
        <p>{preview.file} · {dateLabel.format(new Date(preview.backup.exportedAt))} · Format {preview.backup.version}
          {" · "}{preview.backup.mode === "legacy" ? "Legacy checklist" : "IndexedDB"}</p>
        <dl className="insights-counts">{Object.entries(preview.backup.counts).map(([key, count]) => <div key={key}>
          <dt>{summaries[key]}</dt><dd>{count} incoming · {preview.current[key] ?? 0} current</dd>
        </div>)}</dl>
        {!compatible && <p>{mode === "legacy" ? "Complete the optional IndexedDB upgrade, then select this backup again." :
          "This legacy backup can be restored in a legacy-mode workspace. This device will keep IndexedDB active."}{" "}
          {mode === "legacy" && <a href="#/today">Go to storage upgrade</a>}</p>}
        <div className="button-row">
          <button ref={opener} type="button" className="secondary-button" disabled={!compatible || !available || !!busy}
            onClick={() => { setConfirmed(false); setRestoreAppearance(false); setError(""); dialog.current?.showModal(); }}>Review replacement</button>
          <button type="button" className="secondary-button" disabled={!!busy} onClick={() => {
            setPreview(null); setMessage("Backup inspection canceled."); fileInput.current?.focus();
          }}>Cancel inspection</button>
        </div>
      </section>}
      <dialog ref={dialog} className="task-editor settings-dialog" aria-labelledby="restore-workspace-title"
        onCancel={(event) => { event.preventDefault(); if (!active.current) close(); }}>
        <form onSubmit={restore}>
          <h3 id="restore-workspace-title">Replace this workspace?</h3>
          <p>Restore replaces the current {modeLabel} workspace with the records in this file. Create a backup of this workspace before proceeding.</p>
          <label><input type="checkbox" checked={confirmed} disabled={!!busy}
            onChange={(event) => setConfirmed(event.target.checked)} /> I understand that the current workspace will be replaced.</label>
          <label><input type="checkbox" checked={restoreAppearance} disabled={!!busy}
            onChange={(event) => setRestoreAppearance(event.target.checked)} /> Apply the backup’s appearance setting</label>
          <p role="status">{busy}</p>
          {error && <p role="alert" className="notice notice-error">{error}</p>}
          <div className="button-row">
            <button type="button" className="secondary-button" disabled={!!busy} onClick={close}>Cancel restore</button>
            <button type="submit" className="primary-button" disabled={!confirmed || !available || !compatible || !!busy}>Restore and replace</button>
          </div>
        </form>
      </dialog>
    </section>
    <Durability />
    <section className="dashboard-panel settings-panel" aria-labelledby="settings-privacy">
      <h2 id="settings-privacy">Privacy and application</h2>
      <p>Checkpoint 13 · Backup format 1</p>
      <p>Task data stays in this browser. To transfer a workspace, export JSON, move the file yourself, and inspect and restore it on the destination device.</p>
      <p>Reminders work while Todo is open. Browser notification permission is device-specific. Delivery while the app is closed is unavailable.</p>
    </section>
    <section className="dashboard-panel settings-panel" aria-labelledby="settings-install">
      <h2 id="settings-install">Install TODOPWA</h2>
      <ul className="install-options">
        <li><strong>Desktop</strong> — use the browser’s install option when available.</li>
        <li><strong>Android Chrome</strong> — open the browser menu and choose the install or home-screen option.</li>
        <li><strong>iPhone Safari</strong> — use Share, choose Add to Home Screen, and enable Open as Web App when offered.</li>
      </ul>
      <p>Open the app online once and wait for its offline files. Then check that it opens with the network disabled.</p>
    </section>
  </div>;
}
