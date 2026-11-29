let updateBlocked: (() => boolean) | null = null;
let updateReady = false;
const updateListeners = new Set<() => void>();

export function setUpdateReady(ready: boolean): void {
  if (updateReady === ready) return;
  updateReady = ready;
  updateListeners.forEach((listener) => listener());
}

export function isUpdateReady(): boolean {
  return updateReady;
}

export function subscribeToUpdate(listener: () => void): () => void {
  updateListeners.add(listener);
  return () => { updateListeners.delete(listener); };
}

export function setUpdateBlocked(check: (() => boolean) | null): void {
  updateBlocked = check;
}

export function isUpdateBlocked(): boolean {
  return updateBlocked?.() ?? false;
}
