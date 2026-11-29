export const STORAGE_AUTHORITY_LOCK = "todopwa:storage-authority:v1";

export type CoordinationResult<T> =
  | { status: "completed"; value: T }
  | { status: "busy" | "unavailable" }
  | { status: "failed"; error: unknown };

export type AuthorityLockManager = Pick<LockManager, "request">;

/** The caller owns release; the browser releases the lock if its document ends. */
export function holdStorageAuthority(
  locks: AuthorityLockManager | undefined,
): Promise<CoordinationResult<() => void>> {
  return new Promise((resolve) => {
    void withStorageAuthority(locks, () => new Promise<void>((release) => {
      resolve({ status: "completed", value: release });
    })).then((result) => {
      if (result.status !== "completed") resolve(result);
    });
  });
}

/** Try once without queuing work that may become obsolete before it starts. */
export async function withStorageAuthority<T>(
  locks: AuthorityLockManager | undefined,
  operation: () => T | Promise<T>,
): Promise<CoordinationResult<T>> {
  if (!locks) return { status: "unavailable" };
  try {
    return await locks.request(
      STORAGE_AUTHORITY_LOCK,
      { mode: "exclusive", ifAvailable: true },
      async (lock): Promise<CoordinationResult<T>> =>
        lock ? { status: "completed", value: await operation() } : { status: "busy" },
    );
  } catch (error) {
    return { status: "failed", error };
  }
}
