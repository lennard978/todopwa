import { STORAGE_AUTHORITY_LOCK, withStorageAuthority, type AuthorityLockManager } from "./authority-coordinator";

function createTestLockManager(): AuthorityLockManager {
  let held = false;
  const request: LockManager["request"] = async (name, options, callback?) => {
    if (typeof options === "function" || typeof callback !== "function") throw new Error("Expected a nonblocking request");
    expect(name).toBe(STORAGE_AUTHORITY_LOCK);
    expect(options).toEqual({ mode: "exclusive", ifAvailable: true });
    if (held) return callback(null);
    held = true;
    try {
      return await callback({ name, mode: "exclusive" });
    } finally {
      held = false;
    }
  };
  return { request };
}

test("a pending protected operation excludes another operation until persistence settles", async () => {
  const locks = createTestLockManager();
  let finish!: () => void;
  const pending = withStorageAuthority(locks, () => new Promise<string>((resolve) => {
    finish = () => resolve("saved");
  }));
  const competitor = vi.fn();
  await expect(withStorageAuthority(locks, competitor)).resolves.toEqual({ status: "busy" });
  expect(competitor).not.toHaveBeenCalled();
  finish();
  await expect(pending).resolves.toEqual({ status: "completed", value: "saved" });
  await expect(withStorageAuthority(locks, () => "next")).resolves.toEqual({ status: "completed", value: "next" });
});

test("an exception releases ownership and never reports completion", async () => {
  const locks = createTestLockManager();
  const error = new Error("Write rejected");
  await expect(withStorageAuthority(locks, () => { throw error; })).resolves.toEqual({ status: "failed", error });
  await expect(withStorageAuthority(locks, () => true)).resolves.toEqual({ status: "completed", value: true });
});

test("missing or rejecting Web Locks never runs the operation", async () => {
  const operation = vi.fn();
  const error = new Error("Lock request rejected");
  const locks = { request: vi.fn().mockRejectedValue(error) };
  await expect(withStorageAuthority(undefined, operation)).resolves.toEqual({ status: "unavailable" });
  await expect(withStorageAuthority(locks, operation)).resolves.toEqual({ status: "failed", error });
  expect(operation).not.toHaveBeenCalled();
});
