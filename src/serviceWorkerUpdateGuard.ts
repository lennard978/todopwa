let updateBlocked: (() => boolean) | null = null;

export function setUpdateBlocked(check: (() => boolean) | null): void {
  updateBlocked = check;
}

export function isUpdateBlocked(): boolean {
  return updateBlocked?.() ?? false;
}
