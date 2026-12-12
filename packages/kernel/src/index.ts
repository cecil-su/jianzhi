import type { Memory, Retrieval, Storage } from "@jianzhi/protocol";
import { type Component, Context } from "cordis";

export { defineComponent } from "cordis";
export { dataHome, initialConfig, loadConfig } from "./config.js";
export { generate } from "./model.js";

type Services = { storage: Storage; memory: Memory; retrieval: Retrieval };
declare module "cordis" {
  interface Context extends Services {}
}

export type Builtin = Component.Object<void>;

export interface Runtime {
  require<K extends keyof Services>(key: K): Services[K];
  readonly failed: readonly string[];
  dispose(): Promise<void>;
}

// Trusted, in-process components only. Cordis owns dependency resolution and
// resource cleanup; an absent capability must never trigger a silent fallback.
export async function startRuntime(components: readonly Builtin[]): Promise<Runtime> {
  const ctx = new Context();
  const failed: string[] = [];
  let disposed = false;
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
      require<K extends keyof Services>(key: K): Services[K] {
        if (disposed) throw new Error("运行时已停止。");
        const capability = ctx.get(key);
        if (!capability) throw new Error(`能力 ${key} 不可用，请检查插件及其依赖。`);
        return capability;
      },
      async dispose() {
        if (disposed) return;
        disposed = true;
        await ctx.fiber.dispose();
      },
    };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}
