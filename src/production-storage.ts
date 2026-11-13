import { createTodoDatabase } from "./data/database";
import { createLegacyStorageReader } from "./data/migration";
import { LegacyMigrationController } from "./data/migration-controller";
import { createTodoRepositories } from "./data/repositories";
import { verifyActivationEvidence } from "./cutover/activation-verifier";
import { IndexedDbTaskAdapter } from "./cutover/indexeddb-task-adapter";
import type {
  ActivationEvidenceVerifier,
  CutoverStateStorage,
} from "./cutover/storage-mode";

export interface ProductionStorageRuntime {
  controller: LegacyMigrationController;
  adapter: IndexedDbTaskAdapter;
  stateStorage: CutoverStateStorage;
  verifyActivation: ActivationEvidenceVerifier;
}

export function createProductionStorageRuntime(
  storage: Storage = window.localStorage
): ProductionStorageRuntime {
  const database = createTodoDatabase();
  const repositories = createTodoRepositories(database);
  const controller = new LegacyMigrationController({
    source: createLegacyStorageReader(storage),
    database,
    repositories,
  });

  return {
    controller,
    adapter: new IndexedDbTaskAdapter(database, repositories),
    stateStorage: storage,
    verifyActivation: (fingerprint) =>
      verifyActivationEvidence(fingerprint, { database, repositories }),
  };
}
