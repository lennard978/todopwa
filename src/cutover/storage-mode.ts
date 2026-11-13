export const CUTOVER_STATE_KEY = "todopwa:development-cutover-state:v1";
export const CUTOVER_METADATA_VERSION = 1 as const;
const RESTORING_MESSAGE =
  "Stored cutover status is being verified before any storage mode is enabled.";

export type StorageModePhase = "legacy" | "migration-preview" | "migration-confirmation" | "migration-execution" | "migration-verification" | "indexeddb-active" | "recovery-required";

export interface StorageModeState {
  version: typeof CUTOVER_METADATA_VERSION;
  phase: StorageModePhase;
  fingerprint: string | null;
  message: string | null;
  activationVerified: boolean;
}

export type StorageModeEvent =
  | { type: "preview-requested" }
  | { type: "preview-ready"; fingerprint: string }
  | { type: "cancelled" }
  | { type: "confirmed"; fingerprint: string }
  | { type: "migration-succeeded" }
  | { type: "migration-failed"; message: string }
  | { type: "verification-succeeded" }
  | { type: "verification-failed"; message: string }
  | { type: "activated" }
  | { type: "service-worker-updated" }
  | { type: "recover-to-legacy" };

export interface CutoverStateStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ActivationEvidenceVerifier {
  (fingerprint: string): Promise<{ valid: boolean; message: string }>;
}

export type PersistResult =
  | { ok: true }
  | { ok: false; recovery: StorageModeState };

const state = (
  phase: StorageModePhase,
  fingerprint: string | null,
  message: string | null,
  activationVerified = false
): StorageModeState => ({
  version: CUTOVER_METADATA_VERSION,
  phase,
  fingerprint,
  message,
  activationVerified,
});

export const legacyStorageMode = (): StorageModeState => state("legacy", null, null);

export const restoringStorageMode = (): StorageModeState =>
  state("recovery-required", null, RESTORING_MESSAGE);

export const isRestoringStorageMode = (value: StorageModeState): boolean =>
  value.phase === "recovery-required" && value.message === RESTORING_MESSAGE;

const recoveryState = (message: string, fingerprint: string | null = null): StorageModeState =>
  state("recovery-required", fingerprint, message);

export function initialStorageMode(
  storage: CutoverStateStorage,
  key = CUTOVER_STATE_KEY
): StorageModeState {
  try {
    return storage.getItem(key) === null
      ? legacyStorageMode()
      : restoringStorageMode();
  } catch (error) {
    return recoveryState(
      `Cutover status could not be read (${storageErrorName(error)}). Legacy data remains unchanged.`
    );
  }
}

const hasFingerprint = (value: string | null): value is string =>
  typeof value === "string" && value.length === 64 && /^[a-f0-9]+$/.test(value);

export function transitionStorageMode(current: StorageModeState, event: StorageModeEvent): StorageModeState {
  switch (event.type) {
    case "preview-requested":
      return current.phase === "legacy" || current.phase === "recovery-required"
        ? state("migration-preview", null, null)
        : current;
    case "preview-ready":
      return current.phase === "migration-preview" && hasFingerprint(event.fingerprint)
        ? state("migration-confirmation", event.fingerprint, null)
        : current;
    case "cancelled":
    case "recover-to-legacy":
      return legacyStorageMode();
    case "confirmed":
      return current.phase === "migration-confirmation" && hasFingerprint(current.fingerprint) && current.fingerprint === event.fingerprint
        ? state("migration-execution", event.fingerprint, null)
        : current;
    case "migration-succeeded":
      return current.phase === "migration-execution" && hasFingerprint(current.fingerprint)
        ? state("migration-verification", current.fingerprint, null)
        : current;
    case "migration-failed":
    case "verification-failed":
      return recoveryState(event.message, current.fingerprint);
    case "verification-succeeded":
      return current.phase === "migration-verification" && hasFingerprint(current.fingerprint)
        ? state("migration-verification", current.fingerprint, "Migration verified. Activation still requires confirmation.", true)
        : current;
    case "activated":
      return current.phase === "migration-verification" && current.activationVerified && hasFingerprint(current.fingerprint)
        ? state("indexeddb-active", current.fingerprint, null, true)
        : current;
    case "service-worker-updated":
      return current.phase === "migration-execution" || current.phase === "migration-verification"
        ? recoveryState("The application updated during cutover. Verify the preserved legacy source before continuing.", current.fingerprint)
        : current;
  }
}

function parsePersistedState(raw: string): StorageModeState | null {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const allowed = new Set(["version", "phase", "fingerprint", "message", "activationVerified"]);
  if (Object.keys(record).some((key) => !allowed.has(key))) return null;
  if (record.version !== CUTOVER_METADATA_VERSION || typeof record.phase !== "string") return null;
  if (record.fingerprint !== null && typeof record.fingerprint !== "string") return null;
  if (record.message !== null && typeof record.message !== "string") return null;
  if (typeof record.activationVerified !== "boolean") return null;
  const candidate = state(record.phase as StorageModePhase, record.fingerprint, record.message, record.activationVerified);
  const noFingerprint = candidate.fingerprint === null;
  const validFingerprint = hasFingerprint(candidate.fingerprint);
  switch (candidate.phase) {
    case "legacy":
      return noFingerprint && !candidate.activationVerified ? candidate : null;
    case "migration-preview":
      return noFingerprint && candidate.message === null && !candidate.activationVerified ? candidate : null;
    case "migration-confirmation":
    case "migration-execution":
      return validFingerprint && candidate.message === null && !candidate.activationVerified ? candidate : null;
    case "migration-verification":
      return validFingerprint ? candidate : null;
    case "indexeddb-active":
      return validFingerprint && candidate.message === null && candidate.activationVerified ? candidate : null;
    case "recovery-required":
      return (noFingerprint || validFingerprint) && typeof candidate.message === "string" && candidate.message.length > 0 && !candidate.activationVerified ? candidate : null;
    default:
      return null;
  }
}

export async function restoreStorageMode(
  storage: CutoverStateStorage,
  verifyActivation: ActivationEvidenceVerifier,
  key = CUTOVER_STATE_KEY
): Promise<StorageModeState> {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch (error) {
    return recoveryState(`Cutover status could not be read (${storageErrorName(error)}). Legacy data remains unchanged.`);
  }
  if (raw === null) return legacyStorageMode();
  let persisted: StorageModeState | null;
  try {
    persisted = parsePersistedState(raw);
  } catch {
    persisted = null;
  }
  if (!persisted) return recoveryState("Cutover status is malformed, incomplete, or unsupported. No storage mode was activated.");
  if (persisted.phase === "migration-preview" || persisted.phase === "migration-confirmation") {
    return state("legacy", null, "The previous preview expired on reload. Inspect the unchanged legacy source and preview again.");
  }
  if (persisted.phase === "migration-execution" || persisted.phase === "migration-verification") {
    return recoveryState("Cutover was interrupted. Legacy mode remains authoritative until recovery is reviewed.", persisted.fingerprint);
  }
  if (persisted.phase !== "indexeddb-active") return persisted;
  try {
    const verification = await verifyActivation(persisted.fingerprint as string);
    return verification.valid ? persisted : recoveryState(verification.message, persisted.fingerprint);
  } catch (error) {
    return recoveryState(`IndexedDB activation evidence could not be verified (${storageErrorName(error)}).`, persisted.fingerprint);
  }
}

export function persistStorageMode(
  storage: CutoverStateStorage,
  next: StorageModeState,
  key = CUTOVER_STATE_KEY
): PersistResult {
  try {
    storage.setItem(key, JSON.stringify(next));
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      recovery: recoveryState(`Cutover status could not be saved (${storageErrorName(error)}). IndexedDB was not activated.`, next.fingerprint),
    };
  }
}

function storageErrorName(error: unknown): string {
  return typeof error === "object" && error !== null && "name" in error
    ? String(error.name)
    : "unavailable storage";
}
