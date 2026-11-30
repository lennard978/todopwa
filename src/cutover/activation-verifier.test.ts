import "fake-indexeddb/auto";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { createTodoDatabase, type TodoDatabase } from "../data/database";
import {
  LEGACY_MIGRATION_ID,
  runLegacyMigration,
} from "../data/migration";
import {
  createTodoRepositories,
  type TodoRepositories,
} from "../data/repositories";
import { verifyActivationEvidence } from "./activation-verifier";

let sequence = 0;
let database: TodoDatabase;
let repositories: TodoRepositories;
let fingerprint: string;

const raw = JSON.stringify([
  { id: "active", checked: false, title: "Active" },
  { id: "complete", checked: true, title: "Complete" },
]);

beforeEach(async () => {
  sequence += 1;
  database = createTodoDatabase({ name: `activation-verifier-${sequence}`, indexedDB, IDBKeyRange });
  repositories = createTodoRepositories(database, {
    createId: () => `activation-${sequence}`,
    now: () => "2026-07-01T00:00:00.000Z",
  });
  const result = await runLegacyMigration({
    source: { read: () => raw },
    database,
    repositories,
    configuration: { crypto, clock: () => "2026-07-01T00:00:00.000Z" },
  });
  if (result.status !== "migrated") throw new Error("Synthetic migration failed.");
  fingerprint = result.summary.fingerprint;
});

afterEach(async () => {
  database.close();
  await database.delete();
});

const verify = () => verifyActivationEvidence(fingerprint, { database, repositories, crypto });
const metadataKey = (kind: "source" | "verification" | "provenance") =>
  `${LEGACY_MIGRATION_ID}:${kind}:${fingerprint}`;

describe("activation evidence verification", () => {
  it("accepts a complete committed migration", async () => {
    await expect(verify()).resolves.toEqual({ valid: true, message: "IndexedDB activation evidence is valid." });
  });

  it("accepts legitimate edits and soft deletion after activation", async () => {
    const active = await repositories.tasks.get("active");
    if (!active) throw new Error("Task missing.");
    const edited = await repositories.tasks.update(active.id, active.revision, { title: "Edited" });
    await repositories.tasks.softDelete(edited.id, edited.revision);
    await expect(verify()).resolves.toMatchObject({ valid: true });
  });

  it("rejects an incorrect activation fingerprint", async () => {
    await expect(
      verifyActivationEvidence("b".repeat(64), { database, repositories, crypto })
    ).resolves.toMatchObject({ valid: false, message: expect.stringContaining("fingerprint") });
  });

  it("rejects a missing committed migration marker", async () => {
    await database.migrationRecords.clear();
    await expect(verify()).resolves.toMatchObject({ valid: false, message: expect.stringContaining("marker") });
  });

  it("rejects a missing source snapshot", async () => {
    await database.applicationMetadata.where("key").equals(metadataKey("source")).delete();
    await expect(verify()).resolves.toMatchObject({ valid: false, message: expect.stringContaining("snapshot") });
  });

  it("rejects a snapshot whose raw bytes do not match its fingerprint", async () => {
    const source = await database.applicationMetadata.where("key").equals(metadataKey("source")).first();
    if (!source) throw new Error("Snapshot missing.");
    await database.applicationMetadata.update(source.id, {
      value: { raw: "[]", fingerprint },
    });
    await expect(verify()).resolves.toMatchObject({ valid: false, message: expect.stringContaining("snapshot fingerprint") });
  });

  it("rejects missing verification metadata", async () => {
    await database.applicationMetadata.where("key").equals(metadataKey("verification")).delete();
    await expect(verify()).resolves.toMatchObject({ valid: false, message: expect.stringContaining("verification metadata") });
  });

  it("rejects duplicate verification IDs even when the reported count matches", async () => {
    const verification = await database.applicationMetadata.where("key").equals(metadataKey("verification")).first();
    if (!verification || !verification.value || typeof verification.value !== "object") throw new Error("Verification missing.");
    await database.applicationMetadata.update(verification.id, {
      value: { ...verification.value, verifiedTaskIds: ["active", "active"] },
    });
    await expect(verify()).resolves.toMatchObject({ valid: false, message: expect.stringContaining("task IDs") });
  });

  it("rejects inconsistent provenance metadata", async () => {
    const provenance = await database.applicationMetadata.where("key").equals(metadataKey("provenance")).first();
    if (!provenance) throw new Error("Provenance missing.");
    await database.applicationMetadata.update(provenance.id, { value: [] });
    await expect(verify()).resolves.toMatchObject({ valid: false, message: expect.stringContaining("provenance") });
  });

  it("rejects a missing imported record", async () => {
    await database.tasks.delete("active");
    await expect(verify()).resolves.toMatchObject({ valid: false, message: expect.stringContaining("active") });
  });

  it("reports an unavailable IndexedDB database", async () => {
    database.close();
    vi.spyOn(database, "open").mockRejectedValueOnce(new DOMException("blocked", "InvalidStateError"));
    await expect(verify()).resolves.toMatchObject({ valid: false, message: expect.stringContaining("could not be read") });
  });

  it("rejects an incompatible IndexedDB schema", async () => {
    vi.spyOn(database, "open").mockRejectedValueOnce(
      new DOMException("The requested version is lower than the existing version.", "VersionError")
    );
    await expect(verify()).resolves.toMatchObject({
      valid: false,
      message: expect.stringContaining("could not be opened"),
    });
  });
});
