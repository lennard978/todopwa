import { z } from "zod";
import {
  activityEventSchema, categorySchema, deletionBatchSchema, projectSchema, recurrenceRuleSchema,
  reminderDeliverySchema, reminderSchema, subtaskSchema, tagSchema, taskListSchema,
  taskOccurrenceSchema, taskSchema, taskTagSchema, userPreferencesSchema,
} from "./schemas";
import { sha256Fingerprint } from "./fingerprint";
import { priorityLabels, validDateOnly } from "../task-details";
import type { LegacyTask } from "../types";

export const BACKUP_LIMIT = 32 * 1024 * 1024;
export const RECORD_LIMIT = 100_000;
const legacyTask = z.strictObject({ id: z.string().min(1), title: z.string(), checked: z.boolean() });
const portableSchemas = {
  tasks: taskSchema, subtasks: subtaskSchema, projects: projectSchema, lists: taskListSchema, categories: categorySchema,
  tags: tagSchema, taskTags: taskTagSchema, recurrenceRules: recurrenceRuleSchema, taskOccurrences: taskOccurrenceSchema,
  reminders: reminderSchema, reminderDeliveries: reminderDeliverySchema, activityEvents: activityEventSchema,
  preferences: userPreferencesSchema, deletionBatches: deletionBatchSchema,
};
export type PortableTable = keyof typeof portableSchemas;
export const portableTables = Object.keys(portableSchemas) as PortableTable[];
export type Collections = { [Table in PortableTable]: z.output<typeof portableSchemas[Table]>[] };
export type BackupPayload =
  | { mode: "legacy"; data: LegacyTask[] }
  | { mode: "indexeddb"; data: Collections };
const theme = z.enum(["system", "light", "dark"]);
const header = z.strictObject({
  app: z.literal("todopwa"), version: z.literal(1), exportedAt: z.iso.datetime(), source: z.string().min(1).max(100),
  mode: z.enum(["legacy", "indexeddb"]), theme, counts: z.record(z.string(), z.number().int().nonnegative()),
  data: z.unknown(), checksum: z.string().regex(/^[a-f0-9]{64}$/),
});
export type BackupTheme = z.output<typeof theme>;
export type Backup = Omit<z.output<typeof header>, "data" | "mode"> & BackupPayload;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function canonical(value: unknown, depth = 0): string {
  if (depth > 80) throw new Error("The backup contains excessively nested data.");
  if (Array.isArray(value)) return "[" + value.map((entry) => canonical(entry, depth + 1)).join(",") + "]";
  if (object(value)) return "{" + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ":" + canonical(value[key], depth + 1)).join(",") + "}";
  return JSON.stringify(value);
}
export function canonicalCollections(data: Collections): Collections {
  return Object.fromEntries(portableTables.map((key) => [key, [...data[key]].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)])) as Collections;
}
export function countRecords(payload: BackupPayload): Record<string, number> {
  if (payload.mode === "legacy") return { tasks: payload.data.length };
  const data = payload.data;
  return Object.fromEntries(portableTables.map((table) => [table, data[table].length]));
}
function distinct<T>(items: T[], key: (item: T) => string, label: string) {
  const seen = new Set<string>();
  for (const item of items) {
    const id = key(item);
    if (seen.has(id)) throw new Error(`Duplicate ${label}: ${id}`);
    seen.add(id);
  }
}
const pair = (...values: Array<string | null>) => JSON.stringify(values);

export function validateCollections(data: Collections): void {
  const maps = Object.fromEntries(portableTables.map((key) => [key, new Map(data[key].map((entry) => [entry.id, entry]))])) as
    { [Table in PortableTable]: Map<string, Collections[Table][number]> };
  const require = <Table extends PortableTable>(key: Table, id: string, deleted: boolean) => {
    const record = maps[key].get(id);
    if (!record || (!deleted && record.deletedAt)) throw new Error(`Invalid relationship: ${key} record ${id} is missing or deleted.`);
    return record;
  };
  for (const key of portableTables) {
    distinct<{ id: string }>(data[key], (record) => record.id, `${key} ID`);
    for (const record of data[key]) {
      if (record.deletionBatchId) require("deletionBatches", record.deletionBatchId, false);
      if (key === "deletionBatches" && (record.deletedAt || record.deletionBatchId)) throw new Error("Deletion batches must remain available.");
    }
  }
  const deleted = (record: { deletedAt: string | null }) => record.deletedAt !== null;
  const calendarDay = (value: string) => validDateOnly(value.slice(0, 10));
  for (const item of data.lists) if (item.projectId) require("projects", item.projectId, deleted(item));
  for (const item of data.tasks) {
    if (item.projectId) require("projects", item.projectId, deleted(item));
    if (!item.listId && item.projectId) throw new Error("An Inbox task cannot belong to a project.");
    if (item.listId && require("lists", item.listId, deleted(item)).projectId !== item.projectId && !deleted(item)) {
      throw new Error("A task’s project must match its list.");
    }
    if (item.categoryId) require("categories", item.categoryId, deleted(item));
    if (item.dueAt && !calendarDay(item.dueAt)) throw new Error("A task has an invalid due day.");
  }
  for (const item of data.subtasks) require("tasks", item.taskId, deleted(item));
  distinct(data.tags, (item) => item.normalizedName, "normalized tag name");
  distinct(data.taskTags, (item) => pair(item.taskId, item.tagId), "task-tag pair");
  for (const item of data.taskTags) {
    require("tasks", item.taskId, deleted(item));
    require("tags", item.tagId, deleted(item));
  }
  distinct(data.recurrenceRules, (item) => item.taskId, "recurrence task");
  for (const item of data.recurrenceRules) {
    require("tasks", item.taskId, deleted(item));
    distinct(item.daysOfWeek, String, "weekday");
  }
  distinct(data.taskOccurrences, (item) => pair(item.recurrenceRuleId, item.scheduledFor.slice(0, 10)), "scheduled date for one rule");
  for (const item of data.taskOccurrences) {
    require("tasks", item.taskId, deleted(item));
    if (require("recurrenceRules", item.recurrenceRuleId, deleted(item)).taskId !== item.taskId ||
        (item.completedAt && item.skippedAt) || !calendarDay(item.scheduledFor)) throw new Error("Inconsistent recurring occurrence.");
  }
  distinct(data.reminders.filter((item) => !item.deletedAt && item.status !== "cancelled"),
    (item) => pair(item.taskId, item.occurrenceId), "current reminder for one task or occurrence");
  for (const item of data.reminders) {
    require("tasks", item.taskId, deleted(item));
    if (item.occurrenceId && require("taskOccurrences", item.occurrenceId, deleted(item)).taskId !== item.taskId) {
      throw new Error("A reminder’s occurrence must belong to the same task.");
    }
  }
  for (const item of data.reminderDeliveries) require("reminders", item.reminderId, deleted(item));
  const activities = { task: "tasks", subtask: "subtasks", project: "projects", list: "lists",
    category: "categories", tag: "tags", reminder: "reminders" } as const;
  for (const item of data.activityEvents) require(activities[item.entityType], item.entityId, deleted(item));
}

function parsePayload(input: z.output<typeof header>): BackupPayload {
  if (input.mode === "legacy") {
    const data = z.array(legacyTask).max(RECORD_LIMIT).parse(input.data);
    distinct(data, (item) => item.id, "task ID");
    return { mode: "legacy", data };
  }
  const value = input.data;
  if (!object(value) || Object.keys(value).length !== portableTables.length ||
    portableTables.some((table) => !Array.isArray(value[table]))) throw new Error("The portable collections do not match backup format 1.");
  const size = portableTables.reduce((total, table) => total + (value[table] as unknown[]).length, 0);
  if (size > RECORD_LIMIT) throw new Error("The backup exceeds the supported record count.");
  const data = Object.fromEntries(portableTables.map((table) =>
    [table, z.array(portableSchemas[table]).parse(value[table])])) as Collections;
  // Schema transformations must never silently discard or rewrite imported fields.
  if (canonical(value) !== canonical(data)) throw new Error("Backup contains unknown or noncanonical record fields.");
  validateCollections(data);
  return { mode: "indexeddb", data };
}

export async function createBackup(payload: BackupPayload, appearance: BackupTheme, now = new Date()): Promise<string> {
  const counts = countRecords(payload);
  if (Object.values(counts).reduce((sum, count) => sum + count, 0) > RECORD_LIMIT) throw new Error("The workspace exceeds the backup record limit.");
  const unsigned = { ...payload, app: "todopwa", version: 1, source: "checkpoint-12", exportedAt: now.toISOString(), theme: appearance, counts };
  const normalized = JSON.stringify(unsigned);
  const canonicalText = canonical(unsigned);
  if (canonical(JSON.parse(normalized)) !== canonicalText) throw new Error("The workspace contains data that cannot be exported as JSON.");
  const checksum = await sha256Fingerprint(canonicalText, crypto);
  const result = normalized.slice(0, -1) + ',"checksum":"' + checksum + '"}';
  if (new TextEncoder().encode(result).byteLength > BACKUP_LIMIT) throw new Error("The workspace exceeds the backup file size limit.");
  parsePayload(header.parse(JSON.parse(result)));
  return result;
}

export async function inspectBackup(text: string): Promise<Backup> {
  if (new TextEncoder().encode(text).byteLength > BACKUP_LIMIT) throw new Error("The backup exceeds the 32 MiB file size limit.");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("The selected file is not valid JSON."); }
  if (!object(value) || value.app !== "todopwa") throw new Error("This is not a TODOPWA backup.");
  if (value.version !== 1) throw new Error("Unsupported TODOPWA backup format version.");
  const parsed = header.parse(value);
  const { checksum, ...unsigned } = parsed;
  if (await sha256Fingerprint(canonical(unsigned), crypto) !== checksum) throw new Error("Backup checksum mismatch.");
  const payload = parsePayload(parsed);
  if (canonical(parsed.counts) !== canonical(countRecords(payload))) throw new Error("Backup record counts do not match its contents.");
  return { ...parsed, ...payload };
}

export async function snapshotFingerprint(payload: BackupPayload): Promise<string> {
  return sha256Fingerprint(canonical(payload.mode === "indexeddb" ? { ...payload, data: canonicalCollections(payload.data) } : payload), crypto);
}

const csvCell = (value: string | number = "") => {
  const text = String(value);
  const escaped = /^[\t\r\n]|^[\s\uFEFF]*[=+@\-＝＋＠－]/u.test(text) ? "'" + text : text;
  return '"' + escaped.replaceAll('"', '""') + '"';
};

export function taskCsv(payload: BackupPayload): string {
  const columns = ["ID", "Title", "Description", "Status", "Priority", "Due date", "Completion timestamp", "Project",
    "List", "Category", "Tags", "Subtasks", "Completed subtasks", "Creation timestamp"];
  const encode = (row: Array<string | number | undefined>) => row.map(csvCell).join(",");
  if (payload.mode === "legacy") return "\uFEFF" + [encode(columns), ...payload.data.map((task) =>
    encode([task.id, task.title, "", task.checked ? "completed" : "active", "", "", "", "", "", "", "", "", "", ""]))].join("\r\n") + "\r\n";
  const data = payload.data;
  const names = (rows: Array<{ id: string; name: string }>) => new Map(rows.map(({ id, name }) => [id, name]));
  const projects = names(data.projects), lists = names(data.lists), categories = names(data.categories), tags = names(data.tags);
  const byTask = new Map<string, string[]>(), children = new Map<string, number[]>();
  for (const link of data.taskTags) if (!link.deletedAt) {
    const labels = byTask.get(link.taskId) ?? [];
    labels.push(tags.get(link.tagId) ?? "");
    byTask.set(link.taskId, labels);
  }
  for (const subtask of data.subtasks) if (!subtask.deletedAt) {
    const [total = 0, complete = 0] = children.get(subtask.taskId) ?? [];
    children.set(subtask.taskId, [total + 1, complete + Number(subtask.checked)]);
  }
  return "\uFEFF" + [encode(columns), ...data.tasks.filter((task) => !task.deletedAt).sort((a,b) => a.order - b.order).map((task) =>
    encode([task.id, task.title, task.notes ?? "", task.status, priorityLabels[task.priority], task.dueAt?.slice(0, 10),
      task.completedAt ?? "", projects.get(task.projectId ?? ""), lists.get(task.listId ?? ""), categories.get(task.categoryId ?? ""),
      byTask.get(task.id)?.join(", "), children.get(task.id)?.[0] ?? 0, children.get(task.id)?.[1] ?? 0, task.createdAt]))].join("\r\n") + "\r\n";
}
