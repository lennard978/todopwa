import { z } from "zod";
import { TASK_TITLE_LIMIT } from "../task-title";
import { DESCRIPTION_LIMIT, TAG_NAME_LIMIT } from "../task-details";
import type {
  ActivityEvent,
  ApplicationMetadata,
  Category,
  DeletionBatch,
  MigrationRecord,
  Project,
  RecurrenceRule,
  Reminder,
  ReminderDelivery,
  Subtask,
  Tag,
  Task,
  TaskList,
  TaskOccurrence,
  TaskTag,
  UserPreferences,
} from "./models";

const entityIdSchema = z.string().min(1).max(200);
const dateTimeSchema = z.iso.datetime({ offset: true });
const nullableDateTimeSchema = dateTimeSchema.nullable();
const colorSchema = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i, "Color must use six-digit hexadecimal notation")
  .nullable();

const entityFields = {
  id: entityIdSchema,
  createdAt: dateTimeSchema,
  updatedAt: dateTimeSchema,
  revision: z.number().int().nonnegative(),
  deletedAt: nullableDateTimeSchema,
  deletionBatchId: entityIdSchema.nullable(),
};

const orderedEntityFields = {
  ...entityFields,
  order: z.number().finite().nonnegative(),
};

export const taskSchema: z.ZodType<Task> = z.object({
  ...orderedEntityFields,
  title: z
    .string()
    .min(1)
    .max(TASK_TITLE_LIMIT)
    .refine((title) => title.trim().length > 0, "Title cannot be whitespace only"),
  notes: z.string().max(DESCRIPTION_LIMIT).nullable(),
  status: z.enum(["active", "completed", "cancelled"]),
  priority: z.union([
    z.literal(0),
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
  ]),
  projectId: entityIdSchema.nullable(),
  listId: entityIdSchema.nullable(),
  categoryId: entityIdSchema.nullable(),
  dueAt: nullableDateTimeSchema,
  completedAt: nullableDateTimeSchema,
});

export const subtaskSchema: z.ZodType<Subtask> = z.object({
  ...orderedEntityFields,
  taskId: entityIdSchema,
  title: z.string().trim().min(1).max(TASK_TITLE_LIMIT),
  checked: z.boolean(),
});

export const projectSchema: z.ZodType<Project> = z.object({
  ...orderedEntityFields,
  name: z.string().trim().min(1).max(200),
  description: z.string().max(10_000).nullable(),
  color: colorSchema,
  archivedAt: nullableDateTimeSchema,
});

export const taskListSchema: z.ZodType<TaskList> = z.object({
  ...orderedEntityFields,
  projectId: entityIdSchema.nullable(),
  name: z.string().trim().min(1).max(200),
  color: colorSchema,
});

export const categorySchema: z.ZodType<Category> = z.object({
  ...orderedEntityFields,
  name: z.string().trim().min(1).max(200),
  color: colorSchema,
});

export const tagSchema: z.ZodType<Tag> = z.object({
  ...entityFields,
  name: z.string().trim().min(1).max(TAG_NAME_LIMIT),
  normalizedName: z.string().trim().min(1).max(TAG_NAME_LIMIT),
  color: colorSchema,
});

export const taskTagSchema: z.ZodType<TaskTag> = z.object({
  ...entityFields,
  taskId: entityIdSchema,
  tagId: entityIdSchema,
});

export const recurrenceRuleSchema: z.ZodType<RecurrenceRule> = z.object({
  ...entityFields,
  taskId: entityIdSchema,
  frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().positive(),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7),
  monthDay: z.number().int().min(1).max(31).nullable(),
  endsAt: nullableDateTimeSchema,
  occurrenceCount: z.number().int().positive().nullable(),
});

export const taskOccurrenceSchema: z.ZodType<TaskOccurrence> = z.object({
  ...entityFields,
  taskId: entityIdSchema,
  recurrenceRuleId: entityIdSchema,
  scheduledFor: dateTimeSchema,
  completedAt: nullableDateTimeSchema,
  skippedAt: nullableDateTimeSchema,
});

export const reminderSchema: z.ZodType<Reminder> = z.object({
  ...entityFields,
  taskId: entityIdSchema,
  occurrenceId: entityIdSchema.nullable(),
  remindAt: dateTimeSchema,
  status: z.enum(["pending", "delivered", "cancelled", "failed"]),
});

export const reminderDeliverySchema: z.ZodType<ReminderDelivery> = z.object({
  ...entityFields,
  reminderId: entityIdSchema,
  channel: z.literal("browser-notification"),
  attemptedAt: dateTimeSchema,
  deliveredAt: nullableDateTimeSchema,
  errorCode: z.string().max(200).nullable(),
});

export const userPreferencesSchema: z.ZodType<UserPreferences> = z.object({
  ...entityFields,
  locale: z.string().trim().min(2).max(50),
  theme: z.enum(["system", "light", "dark"]),
  weekStartsOn: z.union([z.literal(0), z.literal(1)]),
  notificationsEnabled: z.boolean(),
});

export const activityEventSchema: z.ZodType<ActivityEvent> = z.object({
  ...entityFields,
  entityType: z.enum([
    "task",
    "subtask",
    "project",
    "list",
    "category",
    "tag",
    "reminder",
  ]),
  entityId: entityIdSchema,
  action: z.string().trim().min(1).max(200),
  payload: z.record(z.string(), z.unknown()),
});

export const migrationRecordSchema: z.ZodType<MigrationRecord> = z.object({
  ...entityFields,
  migrationKey: z.string().trim().min(1).max(200),
  fromVersion: z.number().int().nonnegative(),
  toVersion: z.number().int().positive(),
  status: z.enum(["pending", "completed", "failed"]),
  completedAt: nullableDateTimeSchema,
  details: z.record(z.string(), z.unknown()),
});

export const deletionBatchSchema: z.ZodType<DeletionBatch> = z.object({
  ...entityFields,
  label: z.string().trim().min(1).max(200),
  restoredAt: nullableDateTimeSchema,
});

export const applicationMetadataSchema: z.ZodType<ApplicationMetadata> =
  z.object({
    ...entityFields,
    key: z.string().trim().min(1).max(200),
    value: z.unknown(),
  });
