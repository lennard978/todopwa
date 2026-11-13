export type EntityId = string;
export type IsoDateTime = string;

export interface EntityFields {
  id: EntityId;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  revision: number;
  deletedAt: IsoDateTime | null;
  deletionBatchId: EntityId | null;
}

export interface OrderedEntityFields extends EntityFields {
  order: number;
}

export type TaskStatus = "active" | "completed" | "cancelled";
export type TaskPriority = 0 | 1 | 2 | 3 | 4;

export interface Task extends OrderedEntityFields {
  title: string;
  notes: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  projectId: EntityId | null;
  listId: EntityId | null;
  categoryId: EntityId | null;
  dueAt: IsoDateTime | null;
  completedAt: IsoDateTime | null;
}

export interface Subtask extends OrderedEntityFields {
  taskId: EntityId;
  title: string;
  checked: boolean;
}

export interface Project extends OrderedEntityFields {
  name: string;
  description: string | null;
  color: string | null;
  archivedAt: IsoDateTime | null;
}

export interface TaskList extends OrderedEntityFields {
  projectId: EntityId | null;
  name: string;
  color: string | null;
}

export interface Category extends OrderedEntityFields {
  name: string;
  color: string | null;
}

export interface Tag extends EntityFields {
  name: string;
  normalizedName: string;
  color: string | null;
}

export interface TaskTag extends EntityFields {
  taskId: EntityId;
  tagId: EntityId;
}

export type RecurrenceFrequency =
  | "daily"
  | "weekly"
  | "monthly"
  | "yearly";

export interface RecurrenceRule extends EntityFields {
  taskId: EntityId;
  frequency: RecurrenceFrequency;
  interval: number;
  daysOfWeek: number[];
  monthDay: number | null;
  endsAt: IsoDateTime | null;
  occurrenceCount: number | null;
}

export interface TaskOccurrence extends EntityFields {
  taskId: EntityId;
  recurrenceRuleId: EntityId;
  scheduledFor: IsoDateTime;
  completedAt: IsoDateTime | null;
  skippedAt: IsoDateTime | null;
}

export type ReminderStatus = "pending" | "delivered" | "cancelled" | "failed";

export interface Reminder extends EntityFields {
  taskId: EntityId;
  occurrenceId: EntityId | null;
  remindAt: IsoDateTime;
  status: ReminderStatus;
}

export interface ReminderDelivery extends EntityFields {
  reminderId: EntityId;
  channel: "browser-notification";
  attemptedAt: IsoDateTime;
  deliveredAt: IsoDateTime | null;
  errorCode: string | null;
}

export interface UserPreferences extends EntityFields {
  locale: string;
  theme: "system" | "light" | "dark";
  weekStartsOn: 0 | 1;
  notificationsEnabled: boolean;
}

export type ActivityEntityType =
  | "task"
  | "subtask"
  | "project"
  | "list"
  | "category"
  | "tag"
  | "reminder";

export interface ActivityEvent extends EntityFields {
  entityType: ActivityEntityType;
  entityId: EntityId;
  action: string;
  payload: Record<string, unknown>;
}

export type MigrationStatus = "pending" | "completed" | "failed";

export interface MigrationRecord extends EntityFields {
  migrationKey: string;
  fromVersion: number;
  toVersion: number;
  status: MigrationStatus;
  completedAt: IsoDateTime | null;
  details: Record<string, unknown>;
}

export interface DeletionBatch extends EntityFields {
  label: string;
  restoredAt: IsoDateTime | null;
}

export interface ApplicationMetadata extends EntityFields {
  key: string;
  value: unknown;
}

export type PersistedEntity =
  | Task
  | Subtask
  | Project
  | TaskList
  | Category
  | Tag
  | TaskTag
  | RecurrenceRule
  | TaskOccurrence
  | Reminder
  | ReminderDelivery
  | UserPreferences
  | ActivityEvent
  | MigrationRecord
  | DeletionBatch
  | ApplicationMetadata;

export type EntityCreateInput<T extends EntityFields> = Omit<
  T,
  keyof EntityFields
>;

export type EntityUpdateInput<T extends EntityFields> = Partial<
  Omit<T, keyof EntityFields>
>;
