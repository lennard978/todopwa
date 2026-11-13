import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import "./cutover.css";
import { createTodoDatabase } from "../data/database";
import { createLegacyStorageReader } from "../data/migration";
import { LegacyMigrationController } from "../data/migration-controller";
import { createTodoRepositories } from "../data/repositories";
import { CutoverApp } from "./CutoverApp";
import { IndexedDbTaskAdapter } from "./indexeddb-task-adapter";
import { verifyActivationEvidence } from "./activation-verifier";

const container = document.getElementById("cutover-root");
if (!container) throw new Error("The development cutover root was not found.");

const database = createTodoDatabase();
const repositories = createTodoRepositories(database);
const source = createLegacyStorageReader(window.localStorage);
const controller = new LegacyMigrationController({
  source,
  database,
  repositories,
});
const adapter = new IndexedDbTaskAdapter(database, repositories);
const verifyActivation = (fingerprint: string) =>
  verifyActivationEvidence(fingerprint, { database, repositories });

createRoot(container).render(
  <StrictMode>
    <CutoverApp
      controller={controller}
      adapter={adapter}
      legacySource={() => window.localStorage.getItem("items")}
      stateStorage={window.localStorage}
      verifyActivation={verifyActivation}
    />
  </StrictMode>
);
