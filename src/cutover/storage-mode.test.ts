import {
  CUTOVER_METADATA_VERSION,
  CUTOVER_STATE_KEY,
  legacyStorageMode,
  persistStorageMode,
  restoreStorageMode,
  transitionStorageMode,
  type CutoverStateStorage,
  type StorageModeState,
} from "./storage-mode";

const fingerprint = "a".repeat(64);

class MemoryStorage implements CutoverStateStorage {
  value: string | null = null;
  getItem(): string | null { return this.value; }
  setItem(_key: string, value: string): void { this.value = value; }
}

const persisted = (overrides: Partial<StorageModeState> = {}): StorageModeState => ({
  version: CUTOVER_METADATA_VERSION,
  phase: "legacy",
  fingerprint: null,
  message: null,
  activationVerified: false,
  ...overrides,
});

const restore = (storage: CutoverStateStorage, valid = true) =>
  restoreStorageMode(storage, async () => ({ valid, message: "evidence rejected" }));

describe("storage mode metadata safety", () => {
  it("defaults to legacy without invoking activation verification", async () => {
    const verifier = vi.fn().mockResolvedValue({ valid: true, message: "ok" });
    await expect(restoreStorageMode(new MemoryStorage(), verifier)).resolves.toEqual(legacyStorageMode());
    expect(verifier).not.toHaveBeenCalled();
  });

  it.each([
    ["unknown phase", { ...persisted(), phase: "unknown" }],
    ["missing fingerprint", persisted({ phase: "indexeddb-active", activationVerified: true })],
    ["wrong fingerprint type", { ...persisted(), phase: "indexeddb-active", fingerprint: 42, activationVerified: true }],
    ["wrong verified type", { ...persisted(), phase: "indexeddb-active", fingerprint, activationVerified: "yes" }],
    ["unsupported version", { ...persisted(), version: 2 }],
    ["impossible legacy evidence", persisted({ fingerprint, activationVerified: true })],
  ])("rejects %s metadata", async (_name, value) => {
    const storage = new MemoryStorage();
    storage.value = JSON.stringify(value);
    await expect(restore(storage)).resolves.toMatchObject({ phase: "recovery-required" });
  });

  it("rejects malformed JSON", async () => {
    const storage = new MemoryStorage();
    storage.value = "{";
    await expect(restore(storage)).resolves.toMatchObject({ phase: "recovery-required" });
  });

  it("handles unavailable metadata storage", async () => {
    const storage: CutoverStateStorage = {
      getItem: () => { throw new DOMException("denied", "SecurityError"); },
      setItem: vi.fn(),
    };
    await expect(restore(storage)).resolves.toMatchObject({
      phase: "recovery-required",
      message: expect.stringContaining("SecurityError"),
    });
  });

  it("does not report activation after a quota failure", () => {
    const storage: CutoverStateStorage = {
      getItem: () => null,
      setItem: () => { throw new DOMException("full", "QuotaExceededError"); },
    };
    const result = persistStorageMode(
      storage,
      persisted({ phase: "indexeddb-active", fingerprint, activationVerified: true })
    );
    expect(result).toMatchObject({
      ok: false,
      recovery: { phase: "recovery-required", message: expect.stringContaining("QuotaExceededError") },
    });
  });

  it("requires matching preview, verification, and separate activation", () => {
    let current = transitionStorageMode(legacyStorageMode(), { type: "preview-requested" });
    current = transitionStorageMode(current, { type: "preview-ready", fingerprint });
    expect(transitionStorageMode(current, { type: "confirmed", fingerprint: "b".repeat(64) })).toBe(current);
    current = transitionStorageMode(current, { type: "confirmed", fingerprint });
    current = transitionStorageMode(current, { type: "migration-succeeded" });
    expect(transitionStorageMode(current, { type: "activated" })).toBe(current);
    current = transitionStorageMode(current, { type: "verification-succeeded" });
    expect(transitionStorageMode(current, { type: "activated" })).toMatchObject({
      phase: "indexeddb-active",
      activationVerified: true,
    });
  });

  it("turns interrupted execution and verification into recovery on reload", async () => {
    const storage = new MemoryStorage();
    for (const phase of ["migration-execution", "migration-verification"] as const) {
      storage.value = JSON.stringify(persisted({ phase, fingerprint }));
      await expect(restore(storage)).resolves.toMatchObject({ phase: "recovery-required", fingerprint });
    }
  });

  it("restores active mode only after evidence verification", async () => {
    const storage = new MemoryStorage();
    storage.value = JSON.stringify(persisted({ phase: "indexeddb-active", fingerprint, activationVerified: true }));
    const verifier = vi.fn().mockResolvedValue({ valid: true, message: "ok" });
    await expect(restoreStorageMode(storage, verifier)).resolves.toMatchObject({ phase: "indexeddb-active" });
    expect(verifier).toHaveBeenCalledWith(fingerprint);
    await expect(restore(storage, false)).resolves.toMatchObject({ phase: "recovery-required" });
  });

  it("persists cutover state separately from legacy items", () => {
    const values = new Map<string, string>([["items", "legacy-bytes"]]);
    const storage: CutoverStateStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
    };
    expect(persistStorageMode(storage, legacyStorageMode())).toEqual({ ok: true });
    expect(values.get("items")).toBe("legacy-bytes");
    expect(values.has(CUTOVER_STATE_KEY)).toBe(true);
  });
});
