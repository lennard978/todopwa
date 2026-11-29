export const TASK_TITLE_LIMIT = 500;

export function validateTaskTitle(title: string): string | null {
  if (!title.trim()) return "Enter a task title.";
  if (title.trim().length > TASK_TITLE_LIMIT) return `Use ${TASK_TITLE_LIMIT} characters or fewer.`;
  return null;
}
