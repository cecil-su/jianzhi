import type { Continuity, Episodes, Memory, Retrieval, Storage } from "@jianzhi/protocol";
import { type Component, Context } from "cordis";

export { defineComponent } from "cordis";
export { ask, organize, syncSource } from "./bridge.js";
export { dataHome, initialConfig, loadConfig } from "./config.js";
export { checkPlugin, inspectPlugin, installPlugin, listPlugins, setEnabled, uninstallPlugin } from "./plugins.js";

type Services = { storage: Storage; memory: Memory; retrieval: Retrieval; continuity: Continuity; episodes: Episodes };
declare module "cordis" {
  interface Context extends Services {}
}

export type Builtin = Component.Object<void>;

export interface Runtime {
  require<K extends keyof Services>(key: K): Services[K];
  readonly signal: AbortSignal;
  available(capability: string): boolean;
  readonly failed: readonly string[];
  dispose(): Promise<void>;
}

// Trusted, in-process components only. Cordis owns dependency resolution and
// resource cleanup; an absent capability must never trigger a silent fallback.
export async function startRuntime(components: readonly Builtin[]): Promise<Runtime> {
  const ctx = new Context();
  const failed: string[] = [];
  const lifetime = new AbortController();
  try {
    for (const component of components) {
      const handle = ctx.use(component);
      try {
        await handle;
      } catch {
        await handle.dispose();
        failed.push(component.name ?? "unknown");
      }
    }
    return {
      failed,
      signal: lifetime.signal,
      available(capability) {
        if (lifetime.signal.aborted) return false;
        switch (capability) {
          case "storage.status": return !!ctx.get("storage");
          case "memory.cursor":
          case "memory.ingest":
          case "memory.capture":
          case "memory.remember": return !!ctx.get("memory");
          case "episodes.current":
          case "episodes.plan":
          case "episodes.apply": return !!ctx.get("episodes");
          case "continuity.history":
          case "continuity.resume":
          case "continuity.review":
          case "continuity.contribute": return !!ctx.get("continuity");
          case "retrieval.recall": return !!ctx.get("retrieval");
          default: return false;
        }
      },
      require<K extends keyof Services>(key: K): Services[K] {
        if (lifetime.signal.aborted) throw new Error("运行时已停止。");
        const capability = ctx.get(key);
        if (!capability) throw new Error(`能力 ${key} 不可用，请检查插件及其依赖。`);
        return capability;
      },
      async dispose() {
        if (lifetime.signal.aborted) return;
        lifetime.abort();
        await ctx.fiber.dispose();
      },
    };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}
