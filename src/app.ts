import { type Builtin, type Runtime, startRuntime } from "@jianzhi/kernel";
import { continuity } from "@jianzhi/continuity";
import { memory } from "@jianzhi/memory";
import { retrieval } from "@jianzhi/retrieval";
import { sqlite } from "@jianzhi/storage-sqlite";

export function startApplication(storage: Builtin = sqlite): Promise<Runtime> {
  return startRuntime([storage, memory, retrieval, continuity]);
}
