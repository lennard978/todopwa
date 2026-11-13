import { openTodoDatabase, type TodoDatabase } from "./database";
import {
  analyzeLegacySource,
  checkRollbackEligibility,
  classifyLegacySourceChange,
  detectMigrationConflicts,
  readCommittedMigrationState,
  runLegacyMigration,
  type LegacyAnalysis,
  type LegacySourceReader,
  type MigrationConfiguration,
  type MigrationConflict,
  type MigrationIssue,
  type MigrationResult,
  type RollbackEligibility,
} from "./migration";
import type { TodoRepositories } from "./repositories";

export interface MigrationCollisionPreview {
  sourceIndex: number;
  requestedId: string;
  kind: "legacy-id" | "replacement-id";
}

export interface MigrationPreview {
  fingerprint: string;
  sourceCount: number;
  validCount: number;
  salvageableCount: number;
  quarantinedCount: number;
  importableCount: number;
  issues: MigrationIssue[];
  collisions: MigrationCollisionPreview[];
  fatal: boolean;
  preservation: {
    originalSourceUnchanged: true;
    rawSnapshotOnExecution: true;
    completedTimestampUnknown: true;
    inboxUsesNullListId: true;
  };
}

export type PreviewResult =
  | { status: "no-source" }
  | { status: "preview-ready"; preview: MigrationPreview };

export type ControlledMigrationResult =
  | { status: "confirmation-required" }
  | {
      status: "preview-stale";
      previewFingerprint: string;
      currentFingerprint: string;
    }
  | {
      status: "executed";
      migration: MigrationResult;
      recovery: MigrationRecoveryReport;
    }
  | { status: "no-source" };

export interface MigrationRecoveryReport {
  committed: boolean;
  fingerprint: string | null;
  batchId: string | null;
  snapshotPreserved: boolean;
  verificationPreserved: boolean;
  conflicts: MigrationConflict[];
  rollback: RollbackEligibility;
  destructiveRollbackAvailable: false;
}

export interface ConfirmMigrationRequest {
  confirmed: boolean;
  previewFingerprint: string;
}

export interface MigrationControllerDependencies {
  source: LegacySourceReader;
  database: TodoDatabase;
  repositories: TodoRepositories;
  configuration?: MigrationConfiguration;
}

export class LegacyMigrationController {
  constructor(private readonly dependencies: MigrationControllerDependencies) {}

  async inspectLegacySource(): Promise<LegacyAnalysis | null> {
    const raw = await this.dependencies.source.read();
    if (raw === null) return null;
    return analyzeLegacySource(raw, this.dependencies.configuration);
  }

  async preview(): Promise<PreviewResult> {
    const analysis = await this.inspectLegacySource();
    if (!analysis) return { status: "no-source" };
    await openTodoDatabase(this.dependencies.database);
    return {
      status: "preview-ready",
      preview: await this.toPreview(analysis),
    };
  }

  async confirmAndExecute(
    request: ConfirmMigrationRequest
  ): Promise<ControlledMigrationResult> {
    if (!request.confirmed) return { status: "confirmation-required" };
    const analysis = await this.inspectLegacySource();
    if (!analysis) return { status: "no-source" };
    if (analysis.fingerprint !== request.previewFingerprint) {
      return {
        status: "preview-stale",
        previewFingerprint: request.previewFingerprint,
        currentFingerprint: analysis.fingerprint,
      };
    }
    const migration = await runLegacyMigration(this.dependencies);
    const recovery = await this.getRecoveryReport();
    return { status: "executed", migration, recovery };
  }

  async detectSourceChange(
    previousFingerprint: string | null
  ): Promise<ReturnType<typeof classifyLegacySourceChange>> {
    const analysis = await this.inspectLegacySource();
    return classifyLegacySourceChange(
      previousFingerprint,
      analysis?.fingerprint ?? null
    );
  }

  async getRecoveryReport(): Promise<MigrationRecoveryReport> {
    await openTodoDatabase(this.dependencies.database);
    const state = await readCommittedMigrationState(this.dependencies.database);
    if (!state) {
      return {
        committed: false,
        fingerprint: null,
        batchId: null,
        snapshotPreserved: false,
        verificationPreserved: false,
        conflicts: [],
        rollback: { eligible: false, conflicts: [] },
        destructiveRollbackAvailable: false,
      };
    }
    const metadata = await this.dependencies.repositories.applicationMetadata.list({
      includeDeleted: true,
    });
    const snapshotPreserved = metadata.some(
      ({ key }) => key.includes(":source:") && key.endsWith(state.fingerprint)
    );
    const verificationPreserved = metadata.some(
      ({ key }) =>
        key.includes(":verification:") && key.endsWith(state.fingerprint)
    );
    const conflicts = await detectMigrationConflicts(
      this.dependencies.repositories,
      state.provenance
    );
    const rollback = await checkRollbackEligibility(
      this.dependencies.repositories,
      state.provenance
    );
    return {
      committed: true,
      fingerprint: state.fingerprint,
      batchId: state.summary.batchId,
      snapshotPreserved,
      verificationPreserved,
      conflicts,
      rollback,
      destructiveRollbackAvailable: false,
    };
  }

  private async toPreview(analysis: LegacyAnalysis): Promise<MigrationPreview> {
    const collisions: MigrationCollisionPreview[] = [];
    for (const plan of analysis.plans) {
      if (plan.preferredId) {
        if (await this.dependencies.database.tasks.get(plan.preferredId)) {
          collisions.push({
            sourceIndex: plan.sourceIndex,
            requestedId: plan.preferredId,
            kind: "legacy-id",
          });
        }
      } else if (await this.dependencies.database.tasks.get(plan.replacementIdBase)) {
        collisions.push({
          sourceIndex: plan.sourceIndex,
          requestedId: plan.replacementIdBase,
          kind: "replacement-id",
        });
      }
    }
    return {
      fingerprint: analysis.fingerprint,
      sourceCount: analysis.sourceCount,
      validCount: analysis.validCount,
      salvageableCount: analysis.salvageableCount,
      quarantinedCount: analysis.quarantinedCount,
      importableCount: analysis.plans.length,
      issues: analysis.issues,
      collisions,
      fatal: analysis.fatal,
      preservation: {
        originalSourceUnchanged: true,
        rawSnapshotOnExecution: true,
        completedTimestampUnknown: true,
        inboxUsesNullListId: true,
      },
    };
  }
}
