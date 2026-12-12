import { collect, latest } from "./inbox.js";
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
  z.strictObject({ action: z.enum(["pause", "resume", "dismiss", "mute", "unmute", "archive"]) }),
]);

function update(view: View, route: Route, id: string, previous: FocusRevision | undefined,
    input: FocusChange): FocusRevision {
  const stamp = { id, version: (previous?.version ?? 0) + 1, savedAt: view.now, action: input.action };
  if (input.action === "add") {
    if (previous) throw new Error("关注标识已使用，不能覆盖或更改类型。");
    return { ...stamp, spec: input.spec, origin: cite(view, route, input.origin), paused: false, dismissed: false };
  }
  if (!previous || previous.action === "revoke") throw new Error("关注不可用。");
  const done = previous.dismissed || project(view, previous).state === "resolved";
  if (input.action === "archive") {
    if (!done || previous.archived) throw new Error("只能归档已处理且尚未归档的关注。");
    return { ...previous, ...stamp, archived: true };
  }
  if (done) throw new Error("关注已处理。");
  if (input.action === "mute" || input.action === "unmute") {
    const muted = input.action === "mute";
    if (!!previous.muted === muted) throw new Error("提醒状态未变化。");
    return { ...previous, ...stamp, muted };
  }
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
    inbox(home, scope) {
      if (!storage.cursor(home, destination("local", scope))) return [];
      return log(home, scope, "write", collect);
    },
    revoke(home, scope, id, expected) {
      return log(home, scope, "write", view => {
        const last = view.history.findLast(r => r.id === id);
        if (!last || last.action === "revoke" || last.version !== expected) throw new Error("关注不可用或版本冲突。");
        const version = expected + 1;
        view.append({ ...last, action: "revoke", version, savedAt: view.now });
        return { id, version, revoked: true };
      });
    },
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
      if (!storage.cursor(home, destination("local", scope))) return [];
      return log(home, scope, "read", view => {
        return latest(view).filter(r => id === undefined || r.id === id).map(r => project(view, r));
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
