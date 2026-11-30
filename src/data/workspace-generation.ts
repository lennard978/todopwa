import type { TodoDatabase } from "./database";

export const markerKey = "workspace-replacement:v1";
type Generation = { epoch: string; floor: number; evidenceIds: string[] };
const initialGeneration: Generation = { epoch: "", floor: 0, evidenceIds: [] };

export async function readWorkspaceGeneration(database: TodoDatabase): Promise<Generation> {
  const record = await database.applicationMetadata.where("key").equals(markerKey).first();
  if (!record) return initialGeneration;
  const value = record.value;
  if (record.deletedAt || !value || typeof value !== "object" || !("epoch" in value) || typeof value.epoch !== "string" ||
    !value.epoch || !("floor" in value) || typeof value.floor !== "number" || !Number.isSafeInteger(value.floor) ||
    value.floor < 1 || !("evidenceIds" in value) || !Array.isArray(value.evidenceIds) ||
    !value.evidenceIds.every((id: unknown) => typeof id === "string")) throw new Error("Workspace generation evidence is invalid.");
  return { epoch: value.epoch, floor: value.floor, evidenceIds: value.evidenceIds as string[] };
}
