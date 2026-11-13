export interface LegacyTask {
  id: string;
  checked: boolean;
  title: string;
}

export type Task = LegacyTask;

export function isTask(value: unknown): value is LegacyTask {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;

  return (
    typeof candidate.id === "string" &&
    typeof candidate.checked === "boolean" &&
    typeof candidate.title === "string"
  );
}

export function isTaskArray(value: unknown): value is LegacyTask[] {
  return Array.isArray(value) && value.every(isTask);
}
