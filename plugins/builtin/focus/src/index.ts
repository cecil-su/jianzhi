import { advance, cite, project, type View } from "./evidence.js";
import { defineComponent } from "@jianzhi/kernel";
import { destination, name, sensitive, type Focus, type FocusChange,
  type FocusRevision, type Route, type Storage } from "@jianzhi/protocol";
import { z } from "zod";

const text = z.string().trim().min(1).max(1024).refine(s => !s.includes("\0"));
const pointer = z.strictObject({ ref: name, sequence: z.int().positive() });
const spec = z.union([
  z.strictObject({ kind: z.literal("commitment"), owner: text, condition: text.optional(), closeWhen: text }),
  z.strictObject({ kind: z.enum(["question", "opportunity", "prediction"]) }),
]);
const change = z.union([
  z.strictObject({ action: z.literal("add"), spec, origin: pointer }),
  z.strictObject({ action: z.enum(["activate", "progress", "resolve", "rebind"]),
    evidence: pointer, quote: z.string().min(1).max(262144) }),
  z.strictObject({ action: z.enum(["pause", "resume", "dismiss"]) }),
]);

function update(view: View, route: Route, id: string, previous: FocusRevision | undefined,
    input: FocusChange): FocusRevision {
  const stamp = { id, version: (previous?.version ?? 0) + 1, savedAt: view.now, action: input.action };
  if (input.action === "add") {
    if (previous) throw new Error("关注标识已使用，不能覆盖或更改类型。");
    return { ...stamp, spec: input.spec, origin: cite(view, route, input.origin), paused: false, dismissed: false };
  }
  if (!previous || previous.dismissed) throw new Error("关注不存在或已停止。");
  if (project(view, previous).state === "resolved") throw new Error("关注已解决。");
  if ("evidence" in input) return advance(view, route, { ...previous, ...stamp }, input);
  if (input.action === "dismiss") {
    if (previous.spec.kind === "commitment") throw new Error("承诺需要可核验的关闭依据。");
    return { ...previous, ...stamp, dismissed: true };
  }
  const paused = input.action === "pause";
  if (previous.paused === paused) throw new Error("研究状态未变化。");
  return { ...previous, ...stamp, paused };
}

function service(storage: Storage): Focus {
  function log<T>(home: string, scope: string, mode: "read" | "write", work: (view: View, route: Route) => T) {
    if (!storage.focusLog) throw new Error("当前存储不支持持续关注。");
    const route = destination("local", scope);
    return storage.focusLog(home, route, mode, view => work(view, route));
  }
  return {
    change(home, scope, id, expected, input) {
      const parsed = change.safeParse(input);
      if (!name.safeParse(id).success || !parsed.success || sensitive.test(JSON.stringify([id, parsed.data]))) {
        throw new Error("关注参数无效或疑似包含凭据。");
      }
      return log(home, scope, "write", (view, route) => {
        const last = view.history.findLast(r => r.id === id);
        if (expected !== (last?.version ?? 0)) throw new Error("关注版本冲突，请重新查看。");
        const next = update(view, route, id, last, parsed.data);
        view.append(next);
        return project(view, next);
      });
    },
    show(home, scope, id) {
      return log(home, scope, "read", view => {
        const latest = new Map(view.history.map(r => [r.id, r]));
        return [...latest.values()].filter(r => id === undefined || r.id === id).map(r => project(view, r));
      });
    },
  };
}

export const focus = defineComponent({
  name: "focus",
  inject: ["storage"],
  apply(ctx) {
    if (ctx.storage.focusLog) ctx.provide("focus", service(ctx.storage));
  },
});
