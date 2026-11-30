import Dexie from "dexie";
import { openTodoDatabase, type TodoDatabase } from "../data/database";
import { LEGACY_MIGRATION_ID, readCommittedMigrationState, sha256Fingerprint, type MigrationProvenance } from "../data/migration";
import type { TodoRepositories } from "../data/repositories";

export interface ActivationVerification { valid: boolean; message: string; }
export interface ActivationVerifierDependencies {
  database: TodoDatabase;
  repositories: TodoRepositories;
  crypto?: Pick<Crypto, "subtle">;
}

const invalid = (message: string): ActivationVerification => ({ valid: false, message });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function validProvenance(value: unknown): value is MigrationProvenance[] {
  return Array.isArray(value) && value.every((item) =>
    isRecord(item) && Number.isInteger(item.sourceIndex) &&
    (item.sourceId === null || typeof item.sourceId === "string") &&
    typeof item.taskId === "string" && item.taskId.length > 0 &&
    Number.isInteger(item.importedRevision) && Number(item.importedRevision) >= 0 &&
    typeof item.title === "string" && typeof item.checked === "boolean" &&
    (item.classification === "valid" || item.classification === "salvageable")
  );
}

export async function verifyActivationEvidence(
  fingerprint: string,
  dependencies: ActivationVerifierDependencies
): Promise<ActivationVerification> {
  const { database, repositories } = dependencies;
  try {
    if (Dexie.currentTransaction?.db !== database) await openTodoDatabase(database);
    const committed = await readCommittedMigrationState(database);
    if (!committed) return invalid("The committed legacy migration marker is missing.");
    if (committed.fingerprint !== fingerprint) return invalid("Activation fingerprint does not match the committed migration.");
    if (committed.summary.fingerprint !== fingerprint || !validProvenance(committed.provenance)) {
      return invalid("Committed migration summary or provenance is invalid.");
    }
    const metadata = await repositories.applicationMetadata.list({ includeDeleted: true });
    const key = (kind: "source" | "verification" | "provenance") => `${LEGACY_MIGRATION_ID}:${kind}:${fingerprint}`;
    const source = metadata.find((item) => item.key === key("source") && item.deletedAt === null);
    const verification = metadata.find((item) => item.key === key("verification") && item.deletedAt === null);
    const provenance = metadata.find((item) => item.key === key("provenance") && item.deletedAt === null);
    if (!source || !isRecord(source.value)) return invalid("The preserved legacy source snapshot is missing.");
    if (typeof source.value.raw !== "string" || source.value.fingerprint !== fingerprint ||
      (await Dexie.waitFor(sha256Fingerprint(source.value.raw, dependencies.crypto ?? crypto))) !== fingerprint) {
      return invalid("The preserved legacy source snapshot fingerprint is invalid.");
    }
    if (!verification || !isRecord(verification.value)) return invalid("Migration verification metadata is missing.");
    if (verification.value.fingerprint !== fingerprint || !Array.isArray(verification.value.verifiedTaskIds)) {
      return invalid("Migration verification metadata is inconsistent.");
    }
    if (!provenance || !validProvenance(provenance.value)) return invalid("Preserved migration provenance is missing or invalid.");
    if (JSON.stringify(provenance.value) !== JSON.stringify(committed.provenance)) {
      return invalid("Preserved provenance does not match the committed migration.");
    }
    const expectedIds = new Set(committed.provenance.map(({ taskId }) => taskId));
    const verifiedIds = verification.value.verifiedTaskIds;
    if (verifiedIds.some((id) => typeof id !== "string" || !expectedIds.has(id)) ||
        verifiedIds.length !== expectedIds.size || new Set(verifiedIds).size !== expectedIds.size) {
      return invalid("Verified imported task IDs do not match migration provenance.");
    }
    const tasks = await database.tasks.bulkGet(committed.provenance.map(({ taskId }) => taskId));
    for (const [index, item] of committed.provenance.entries()) {
      const task = tasks[index];
      if (!task || task.revision < item.importedRevision) return invalid(`Imported task evidence is missing or stale for ${item.taskId}.`);
      if (task.revision === item.importedRevision &&
        (task.title !== item.title || (task.status === "completed") !== item.checked)) {
        return invalid(`Imported task evidence is inconsistent for ${item.taskId}.`);
      }
    }
    return { valid: true, message: "IndexedDB activation evidence is valid." };
  } catch (error) {
    const message = error instanceof Error ? error.message : "IndexedDB is unavailable.";
    return invalid(`IndexedDB activation evidence could not be read: ${message}`);
  }
}
