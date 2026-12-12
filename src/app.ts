import { shadow } from "@jianzhi/shadow";
import { thinking } from "@jianzhi/thinking";
import { focus } from "@jianzhi/focus";
import { type Builtin, type Runtime, startRuntime } from "@jianzhi/kernel";
import { memory } from "@jianzhi/memory";
import { mind } from "@jianzhi/mind";
import { retrieval } from "@jianzhi/retrieval";
import { sqlite } from "@jianzhi/storage-sqlite";

export function startApplication(storage: Builtin = sqlite): Promise<Runtime> {
  return startRuntime([storage, memory, retrieval, mind, focus, thinking, shadow]);
}
