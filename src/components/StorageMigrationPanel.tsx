import type { ReactElement } from "react";
import type { MigrationPreview } from "../data/migration-controller";
import type { StorageModeState } from "../cutover/storage-mode";

interface StorageMigrationPanelProps {
  mode: StorageModeState;
  preview: MigrationPreview | null;
  onPreview: () => void;
  onCancel: () => void;
  onConfirm: () => void;
  onActivate: () => void;
  onRecoverLegacy: () => void;
}

export function StorageMigrationPanel({
  mode,
  preview,
  onPreview,
  onCancel,
  onConfirm,
  onActivate,
  onRecoverLegacy,
}: StorageMigrationPanelProps): ReactElement {
  const panelClass =
    "mx-5 mt-6 rounded-lg border border-gray-600 bg-gray-800 p-4 text-sm text-gray-200 sm:mx-auto sm:max-w-xl";
  const buttonClass =
    "mt-3 rounded-md border border-gray-400 px-3 py-2 text-white focus:outline-none focus:ring-2 focus:ring-blue-300";

  if (mode.phase === "legacy") {
    return (
      <aside className={panelClass} aria-labelledby="storage-upgrade-title">
        <h2 id="storage-upgrade-title" className="font-semibold text-white">
          Optional local storage upgrade
        </h2>
        <p className="mt-2">
          Preview a one-time move to IndexedDB for stronger offline storage. Nothing is imported or activated automatically.
        </p>
        <button type="button" className={buttonClass} onClick={onPreview}>
          Preview storage upgrade
        </button>
      </aside>
    );
  }

  if (mode.phase === "migration-preview") {
    return <p className={panelClass} role="status">Preparing a read-only migration preview…</p>;
  }

  if (mode.phase === "migration-confirmation" && preview) {
    return (
      <aside className={panelClass} aria-labelledby="migration-preview-title">
        <h2 id="migration-preview-title" className="font-semibold text-white">Migration preview</h2>
        <dl className="mt-2 grid grid-cols-2 gap-1">
          <dt>Importable tasks</dt><dd>{preview.importableCount}</dd>
          <dt>Quarantined records</dt><dd>{preview.quarantinedCount}</dd>
          <dt>ID collisions</dt><dd>{preview.collisions.length}</dd>
        </dl>
        {preview.issues.length > 0 && (
          <ul aria-label="Migration issues" className="mt-3 list-disc pl-5">
            {preview.issues.map((issue, index) => (
              <li key={`${issue.code}-${issue.sourceIndex ?? "source"}-${index}`}>{issue.message}</li>
            ))}
          </ul>
        )}
        <p className="mt-3">The original localStorage value will remain unchanged.</p>
        <div className="flex gap-3">
          <button type="button" className={buttonClass} onClick={onConfirm}>Confirm import</button>
          <button type="button" className={buttonClass} onClick={onCancel}>Cancel</button>
        </div>
      </aside>
    );
  }

  if (mode.phase === "migration-execution") {
    return <p className={panelClass} role="status">Importing and verifying tasks. Editing is temporarily disabled.</p>;
  }

  if (mode.phase === "migration-verification") {
    return (
      <aside className={panelClass} aria-labelledby="migration-verified-title">
        <h2 id="migration-verified-title" className="font-semibold text-white">Migration verified</h2>
        <p className="mt-2">Imported data has been verified. Legacy storage is still authoritative until you activate IndexedDB.</p>
        <button type="button" className={buttonClass} onClick={onActivate}>Activate IndexedDB</button>
      </aside>
    );
  }

  if (mode.phase === "recovery-required") {
    return (
      <aside className={panelClass} aria-labelledby="storage-recovery-title">
        <h2 id="storage-recovery-title" className="font-semibold text-white">Storage recovery required</h2>
        <p className="mt-2">{mode.message ?? "Storage authority could not be verified."}</p>
        <p className="mt-2">No data was deleted or migrated automatically. Review other open tabs before choosing legacy mode.</p>
        <button type="button" className={buttonClass} onClick={onRecoverLegacy}>Use preserved legacy tasks</button>
      </aside>
    );
  }

  return <p className={panelClass} role="status">IndexedDB is verified and active.</p>;
}
