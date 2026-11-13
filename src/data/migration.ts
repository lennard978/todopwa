import { openTodoDatabase, type TodoDatabase } from "./database";
import { StorageConflictError, StorageError, toStorageError } from "./errors";
import type { ApplicationMetadata, MigrationRecord, Task } from "./models";
import type { TodoRepositories } from "./repositories";

export const LEGACY_MIGRATION_ID = "legacy-local-storage-items-v1";
export const LEGACY_STORAGE_KEY = "items";

export interface LegacySourceReader {
  read(): string | null | Promise<string | null>;
}

export interface LegacyKeyValueStorage {
  getItem(key: string): string | null;
}

export function createLegacyStorageReader(
  storage: LegacyKeyValueStorage,
  key = LEGACY_STORAGE_KEY
): LegacySourceReader {
  return { read: () => storage.getItem(key) };
}

export type MigrationIssueCode =
  | "duplicate-id"
  | "extra-properties"
  | "indexeddb-id-collision"
  | "invalid-checked"
  | "invalid-id"
  | "invalid-record"
  | "invalid-title"
  | "malformed-json"
  | "non-array-json";

export interface MigrationIssue {
  sourceIndex: number | null;
  code: MigrationIssueCode;
  message: string;
}

export type LegacyRecordClassification =
  | "valid"
  | "salvageable"
  | "quarantined";

export interface MigrationProvenance {
  sourceIndex: number;
  sourceId: string | null;
  taskId: string;
  importedRevision: number;
  title: string;
  checked: boolean;
  classification: Exclude<LegacyRecordClassification, "quarantined">;
}

export interface MigrationVerificationSummary {
  batchId: string;
  sourceCount: number;
  importedCount: number;
  quarantinedCount: number;
  validCount: number;
  salvageableCount: number;
  fingerprint: string;
  verifiedTaskIds: string[];
}

interface ImportPlan {
  sourceIndex: number;
  sourceId: string | null;
  preferredId: string | null;
  replacementIdBase: string;
  title: string;
  checked: boolean;
  classification: Exclude<LegacyRecordClassification, "quarantined">;
}

export interface LegacyAnalysis {
  fingerprint: string;
  raw: string;
  sourceCount: number;
  plans: ImportPlan[];
  issues: MigrationIssue[];
  quarantinedCount: number;
  validCount: number;
  salvageableCount: number;
  fatal: boolean;
}

export interface MigrationConfiguration {
  clock?: () => string;
  crypto?: Pick<Crypto, "subtle">;
  beforeCommit?: () => void;
  maxIdCollisionAttempts?: number;
}

export type MigrationResult =
  | { status: "no-source" }
  | { status: "invalid-source"; analysis: LegacyAnalysis }
  | { status: "migrated"; summary: MigrationVerificationSummary }
  | { status: "already-migrated"; summary: MigrationVerificationSummary }
  | {
      status: "source-changed";
      previousFingerprint: string;
      currentFingerprint: string;
    }
  | { status: "failed"; error: StorageError; fingerprint: string | null };

export interface MigrationDependencies {
  source: LegacySourceReader;
  database: TodoDatabase;
  repositories: TodoRepositories;
  configuration?: MigrationConfiguration;
}

export interface MigrationConflict {
  taskId: string;
  sourceIndex: number;
  reason: "missing" | "modified";
}

export interface RollbackEligibility {
  eligible: boolean;
  conflicts: MigrationConflict[];
}

export interface CommittedMigrationState {
  fingerprint: string;
  summary: MigrationVerificationSummary;
  provenance: MigrationProvenance[];
}

const allowedLegacyKeys = new Set(["id", "checked", "title"]);

export async function sha256Fingerprint(
  source: string,
  cryptoProvider: Pick<Crypto, "subtle"> = crypto
): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  const digest = await cryptoProvider.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function analyzeLegacySource(
  raw: string,
  configuration: MigrationConfiguration = {}
): Promise<LegacyAnalysis> {
  const cryptoProvider = configuration.crypto ?? crypto;
  const fingerprint = await sha256Fingerprint(raw, cryptoProvider);
  const issues: MigrationIssue[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    issues.push({
      sourceIndex: null,
      code: "malformed-json",
      message: "Legacy source is not valid JSON.",
    });
    return emptyFatalAnalysis(raw, fingerprint, issues);
  }
  if (!Array.isArray(parsed)) {
    issues.push({
      sourceIndex: null,
      code: "non-array-json",
      message: "Legacy source must contain an array.",
    });
    return emptyFatalAnalysis(raw, fingerprint, issues);
  }

  const seenIds = new Set<string>();
  const plans: ImportPlan[] = [];
  let quarantinedCount = 0;
  let validCount = 0;
  let salvageableCount = 0;

  for (const [sourceIndex, value] of parsed.entries()) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      issues.push({
        sourceIndex,
        code: "invalid-record",
        message: "Legacy record must be an object.",
      });
      quarantinedCount += 1;
      continue;
    }
    const record = value as Record<string, unknown>;
    const title = record.title;
    const checked = record.checked;
    if (
      typeof title !== "string" ||
      title.length === 0 ||
      title.length > 500 ||
      title.trim().length === 0
    ) {
      issues.push({
        sourceIndex,
        code: "invalid-title",
        message: "Legacy task title is missing or invalid.",
      });
      quarantinedCount += 1;
      continue;
    }
    if (typeof checked !== "boolean") {
      issues.push({
        sourceIndex,
        code: "invalid-checked",
        message: "Legacy task completion value must be boolean.",
      });
      quarantinedCount += 1;
      continue;
    }

    const rawId = record.id;
    const validId =
      typeof rawId === "string" && rawId.length > 0 && rawId.length <= 200;
    const duplicateId = validId && seenIds.has(rawId);
    let classification: "valid" | "salvageable" = "valid";
    if (!validId) {
      classification = "salvageable";
      issues.push({
        sourceIndex,
        code: "invalid-id",
        message: "Legacy task ID will be replaced deterministically.",
      });
    } else if (duplicateId) {
      classification = "salvageable";
      issues.push({
        sourceIndex,
        code: "duplicate-id",
        message: "Duplicate legacy task ID will be replaced deterministically.",
      });
    } else {
      seenIds.add(rawId);
    }

    const extraProperties = Object.keys(record).filter(
      (key) => !allowedLegacyKeys.has(key)
    );
    if (extraProperties.length > 0) {
      classification = "salvageable";
      issues.push({
        sourceIndex,
        code: "extra-properties",
        message: `Ignored legacy properties: ${extraProperties.sort().join(", ")}.`,
      });
    }

    const replacementHash = await sha256Fingerprint(
      `${LEGACY_MIGRATION_ID}:${fingerprint}:${sourceIndex}:${String(rawId)}`,
      cryptoProvider
    );
    plans.push({
      sourceIndex,
      sourceId: validId ? rawId : null,
      preferredId: validId && !duplicateId ? rawId : null,
      replacementIdBase: `legacy-${replacementHash.slice(0, 40)}`,
      title,
      checked,
      classification,
    });
    if (classification === "valid") validCount += 1;
    else salvageableCount += 1;
  }

  return {
    fingerprint,
    raw,
    sourceCount: parsed.length,
    plans,
    issues,
    quarantinedCount,
    validCount,
    salvageableCount,
    fatal: false,
  };
}

export async function runLegacyMigration(
  dependencies: MigrationDependencies
): Promise<MigrationResult> {
  const { source, database, repositories } = dependencies;
  const configuration = dependencies.configuration ?? {};
  const clock = configuration.clock ?? (() => new Date().toISOString());
  let analysis: LegacyAnalysis | undefined;
  try {
    const raw = await source.read();
    if (raw === null) return { status: "no-source" };
    analysis = await analyzeLegacySource(raw, configuration);
    await openTodoDatabase(database);

    if (analysis.fatal) {
      await database.transaction("rw", database.tables, async () => {
        await preserveAnalysis(repositories, analysis as LegacyAnalysis, clock);
        await writeMigrationRecord(
          repositories,
          database,
          analysis as LegacyAnalysis,
          "failed",
          clock
        );
      });
      return { status: "invalid-source", analysis };
    }

    return await database.transaction("rw", database.tables, async () => {
      const currentAnalysis = analysis as LegacyAnalysis;
      const existingMarker = await database.migrationRecords
        .where("migrationKey")
        .equals(LEGACY_MIGRATION_ID)
        .first();
      if (existingMarker?.status === "completed") {
        const previousFingerprint = getDetailString(
          existingMarker.details,
          "fingerprint"
        );
        if (previousFingerprint === currentAnalysis.fingerprint) {
          return {
            status: "already-migrated" as const,
            summary: getSummary(existingMarker),
          };
        }
        return {
          status: "source-changed" as const,
          previousFingerprint,
          currentFingerprint: currentAnalysis.fingerprint,
        };
      }

      const timestamp = clock();
      const issues = [...currentAnalysis.issues];
      const provenance: MigrationProvenance[] = [];
      const importedTasks: Task[] = [];
      for (const plan of currentAnalysis.plans) {
        const resolved = await resolveTaskId(
          database,
          plan,
          configuration.maxIdCollisionAttempts ?? 100
        );
        if (resolved.collided) {
          issues.push({
            sourceIndex: plan.sourceIndex,
            code: "indexeddb-id-collision",
            message:
              "Existing IndexedDB task ID was preserved; imported task received a replacement ID.",
          });
        }
        const classification = resolved.collided
          ? "salvageable"
          : plan.classification;
        const task: Task = {
          id: resolved.id,
          title: plan.title,
          notes: null,
          status: plan.checked ? "completed" : "active",
          priority: 0,
          projectId: null,
          listId: null,
          categoryId: null,
          dueAt: null,
          completedAt: null,
          order: (plan.sourceIndex + 1) * 1000,
          createdAt: timestamp,
          updatedAt: timestamp,
          revision: 0,
          deletedAt: null,
          deletionBatchId: null,
        };
        const imported = await repositories.tasks.createPersisted(task);
        importedTasks.push(imported);
        provenance.push({
          sourceIndex: plan.sourceIndex,
          sourceId: plan.sourceId,
          taskId: imported.id,
          importedRevision: imported.revision,
          title: imported.title,
          checked: plan.checked,
          classification,
        });
      }

      const summary: MigrationVerificationSummary = {
        batchId: `${LEGACY_MIGRATION_ID}:${currentAnalysis.fingerprint}`,
        sourceCount: currentAnalysis.sourceCount,
        importedCount: importedTasks.length,
        quarantinedCount: currentAnalysis.quarantinedCount,
        validCount: provenance.filter(
          ({ classification }) => classification === "valid"
        ).length,
        salvageableCount: provenance.filter(
          ({ classification }) => classification === "salvageable"
        ).length,
        fingerprint: currentAnalysis.fingerprint,
        verifiedTaskIds: importedTasks.map(({ id }) => id),
      };

      await preserveAnalysis(
        repositories,
        currentAnalysis,
        clock,
        issues,
        provenance,
        summary
      );
      configuration.beforeCommit?.();
      await verifyImportedTasks(database, provenance);
      await writeMigrationRecord(
        repositories,
        database,
        currentAnalysis,
        "completed",
        clock,
        summary,
        provenance
      );
      return { status: "migrated" as const, summary };
    });
  } catch (error) {
    return {
      status: "failed",
      error: toStorageError(error),
      fingerprint: analysis?.fingerprint ?? null,
    };
  }
}

export function classifyLegacySourceChange(
  previousFingerprint: string | null,
  currentFingerprint: string | null
): "unchanged" | "changed" | "source-added" | "source-removed" {
  if (previousFingerprint === null) {
    return currentFingerprint === null ? "unchanged" : "source-added";
  }
  if (currentFingerprint === null) return "source-removed";
  return previousFingerprint === currentFingerprint ? "unchanged" : "changed";
}

export function isPreviouslyMigratedTask(
  taskId: string,
  provenance: MigrationProvenance[]
): boolean {
  return provenance.some((item) => item.taskId === taskId);
}

export async function readCommittedMigrationState(
  database: TodoDatabase
): Promise<CommittedMigrationState | null> {
  const marker = await database.migrationRecords
    .where("migrationKey")
    .equals(LEGACY_MIGRATION_ID)
    .first();
  if (!marker || marker.status !== "completed") return null;
  const provenance = marker.details.provenance;
  if (!Array.isArray(provenance)) {
    throw new StorageError(
      "validation-failed",
      "Committed migration provenance is missing."
    );
  }
  return {
    fingerprint: getDetailString(marker.details, "fingerprint"),
    summary: getSummary(marker),
    provenance: provenance as MigrationProvenance[],
  };
}

export async function detectMigrationConflicts(
  repositories: TodoRepositories,
  provenance: MigrationProvenance[]
): Promise<MigrationConflict[]> {
  const conflicts: MigrationConflict[] = [];
  for (const item of provenance) {
    const task = await repositories.tasks.get(item.taskId);
    if (!task) {
      conflicts.push({
        taskId: item.taskId,
        sourceIndex: item.sourceIndex,
        reason: "missing",
      });
    } else if (
      task.revision !== item.importedRevision ||
      task.title !== item.title ||
      (task.status === "completed") !== item.checked
    ) {
      conflicts.push({
        taskId: item.taskId,
        sourceIndex: item.sourceIndex,
        reason: "modified",
      });
    }
  }
  return conflicts;
}

export async function checkRollbackEligibility(
  repositories: TodoRepositories,
  provenance: MigrationProvenance[]
): Promise<RollbackEligibility> {
  const conflicts = await detectMigrationConflicts(repositories, provenance);
  return { eligible: conflicts.length === 0, conflicts };
}

function emptyFatalAnalysis(
  raw: string,
  fingerprint: string,
  issues: MigrationIssue[]
): LegacyAnalysis {
  return {
    fingerprint,
    raw,
    sourceCount: 0,
    plans: [],
    issues,
    quarantinedCount: 0,
    validCount: 0,
    salvageableCount: 0,
    fatal: true,
  };
}

async function resolveTaskId(
  database: TodoDatabase,
  plan: ImportPlan,
  maxAttempts: number
): Promise<{ id: string; collided: boolean }> {
  let collided = false;
  if (plan.preferredId) {
    if (!(await database.tasks.get(plan.preferredId))) {
      return { id: plan.preferredId, collided: false };
    }
    collided = true;
  }
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const id =
      attempt === 0
        ? plan.replacementIdBase
        : `${plan.replacementIdBase}-${attempt}`;
    if (!(await database.tasks.get(id))) {
      return { id, collided };
    }
    collided = true;
  }
  throw new StorageConflictError(
    plan.replacementIdBase,
    0,
    maxAttempts
  );
}

async function preserveAnalysis(
  repositories: TodoRepositories,
  analysis: LegacyAnalysis,
  clock: () => string,
  issues = analysis.issues,
  provenance: MigrationProvenance[] = [],
  summary?: MigrationVerificationSummary
): Promise<void> {
  const timestamp = clock();
  const values: Array<{
    kind: "issues" | "provenance" | "source" | "verification";
    value: unknown;
  }> = [
    {
      kind: "source",
      value: { raw: analysis.raw, fingerprint: analysis.fingerprint },
    },
    { kind: "issues", value: issues },
    { kind: "provenance", value: provenance },
  ];
  if (summary) values.push({ kind: "verification", value: summary });
  const existing = await repositories.applicationMetadata.list({
    includeDeleted: true,
  });
  for (const item of values) {
    const key = metadataKey(item.kind, analysis.fingerprint);
    if (existing.some((metadata) => metadata.key === key)) continue;
    const metadata: ApplicationMetadata = {
      id: `migration-metadata-${item.kind}-${analysis.fingerprint.slice(0, 32)}`,
      key,
      value: item.value,
      createdAt: timestamp,
      updatedAt: timestamp,
      revision: 0,
      deletedAt: null,
      deletionBatchId: null,
    };
    await repositories.applicationMetadata.createPersisted(metadata);
  }
}

async function writeMigrationRecord(
  repositories: TodoRepositories,
  database: TodoDatabase,
  analysis: LegacyAnalysis,
  status: MigrationRecord["status"],
  clock: () => string,
  summary?: MigrationVerificationSummary,
  provenance: MigrationProvenance[] = []
): Promise<void> {
  const existing = await database.migrationRecords
    .where("migrationKey")
    .equals(LEGACY_MIGRATION_ID)
    .first();
  const timestamp = clock();
  const details = {
    fingerprint: analysis.fingerprint,
    summary: summary ?? null,
    provenance,
  };
  if (existing) {
    await repositories.migrationRecords.update(existing.id, existing.revision, {
      status,
      completedAt: status === "completed" ? timestamp : null,
      details,
    });
    return;
  }
  await repositories.migrationRecords.createPersisted({
    id: `migration-${LEGACY_MIGRATION_ID}`,
    migrationKey: LEGACY_MIGRATION_ID,
    fromVersion: 0,
    toVersion: 1,
    status,
    completedAt: status === "completed" ? timestamp : null,
    details,
    createdAt: timestamp,
    updatedAt: timestamp,
    revision: 0,
    deletedAt: null,
    deletionBatchId: null,
  });
}

async function verifyImportedTasks(
  database: TodoDatabase,
  provenance: MigrationProvenance[]
): Promise<void> {
  for (const item of provenance) {
    const task = await database.tasks.get(item.taskId);
    if (
      !task ||
      task.revision !== item.importedRevision ||
      task.title !== item.title ||
      (task.status === "completed") !== item.checked
    ) {
      throw new StorageError(
        "transaction-failed",
        `Imported task ${item.taskId} failed migration verification.`
      );
    }
  }
}

function metadataKey(
  kind: "issues" | "provenance" | "source" | "verification",
  fingerprint: string
): string {
  return `${LEGACY_MIGRATION_ID}:${kind}:${fingerprint}`;
}

function getDetailString(
  details: Record<string, unknown>,
  key: string
): string {
  const value = details[key];
  return typeof value === "string" ? value : "";
}

function getSummary(record: MigrationRecord): MigrationVerificationSummary {
  const summary = record.details.summary;
  if (typeof summary !== "object" || summary === null) {
    throw new StorageError(
      "validation-failed",
      "Committed migration summary is missing."
    );
  }
  return summary as MigrationVerificationSummary;
}
