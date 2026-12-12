import { defineComponent } from "@jianzhi/kernel";
import { destination, name, samePosition, sensitive, type Investigation, type Investigator, type Proposal,
  type Storage, type Thinking, type ThinkRun } from "@jianzhi/protocol";
import { z } from "zod";
import { assess, reports, resume } from "./history.js";
import { current, plan, sameTopic } from "./plan.js";
import { offline } from "./offline.js";

export { offline };

const request = z.strictObject({
  id: name, scope: name, model: name,
  budget: z.strictObject({ calls: z.literal(1), bytes: z.int().positive().max(65536),
    timeoutMs: z.int().positive().max(60000) }),
});
const text = z.string().max(1024).refine(s => !!s.trim() && !s.includes("\0"));
const indices = z.array(z.int().nonnegative()).max(12);
const proposal = z.strictObject({
  finding: text, supporting: indices.nonempty(), counter: indices, alternative: text,
  unknown: text, resumeWhen: text, useful: z.boolean(),
});

function validate(raw: unknown, count: number): Proposal | null {
  if (raw === null) return null;
  const parsed = proposal.safeParse(raw);
  if (!parsed.success || sensitive.test(JSON.stringify(parsed.data))) throw new Error();
  const all = [...parsed.data.supporting, ...parsed.data.counter];
  if (new Set(all).size !== all.length || all.some(i => i >= count)) throw new Error();
  return parsed.data;
}

type Reason = NonNullable<ThinkRun["reason"]>;
const failures: Record<Reason, string> = {
  cancelled: "思考已中断或本次许可已失效", timeout: "思考超时", conflict: "经历或关注版本已变化",
  failed: "提供方调用失败", invalid: "结果或证据编号无效", budget: "超过本次字节预算",
};

async function invoke(provider: Investigator, input: Investigation, signal: AbortSignal) {
  let stop!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(new Error());
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    signal.throwIfAborted();
    return await Promise.race([aborted, provider.investigate(structuredClone(input), signal)]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

function service(storage: Storage, lifetime: AbortSignal): Thinking {
  const thinking: Thinking = {
    history(home, scope, id) {
      if (!name.safeParse(scope).success || (id !== undefined && !name.safeParse(id).success)) {
        throw new Error("请明确提供本地范围和有效的运行标识。");
      }
      if (!storage.research) throw new Error("当前存储不支持思考。");
      const route = destination("local", scope);
      if (!storage.cursor(home, route)) return [];
      return storage.research(home, route, "read", view => reports(view, scope, id));
    },
    offline(home, request, policy) {
      return thinking.run(home, request, offline, policy);
    },
    async run(home, input, provider, policy) {
      const parsed = request.safeParse(input);
      if (!parsed.success || sensitive.test(JSON.stringify(parsed.data))) {
        throw new Error("需要有效的运行标识、本地范围、模型和单次预算。");
      }
      const spec = parsed.data;
      const { id, scope, budget } = spec;
      const route = destination("local", scope);
      if (!policy?.signal || !provider?.investigate) throw new Error("缺少本次许可或调查提供方。");
      const { investigate } = provider;
      const { signal, permits } = policy;
      function permitted() {
        try {
          return !lifetime.aborted && !signal.aborted && policy.signal === signal &&
            policy.permits === permits && provider.model === spec.model && provider.investigate === investigate &&
            policy.permits(structuredClone(spec)) === true;
        } catch {
          return false;
        }
      }
      if (!permitted()) throw new Error("思考未获本次许可。");
      if (!storage.research) throw new Error("当前存储不支持思考。");
      if (!storage.cursor(home, route)) return null;

      // Claim exactly one immutable evidence set before crossing the provider boundary.
      const reservation = storage.research(home, route, "write", view => {
        if (view.runs.some(r => r.id === id)) throw new Error("该运行标识已使用，不重复发起。");
        const snapshot = current(view);
        const selected = plan(view, scope, snapshot);
        if (!selected) return null;
        const previous = view.runs.findLast(r => r.status === "completed" && sameTopic(r, selected));
        const prior = previous && snapshot.visible(previous) ? previous : undefined;
        const delta = resume(selected, prior, spec.model);
        const { input: task, muted, ...topic } = selected;
        const payload = JSON.stringify(task);
        const inputBytes = Buffer.byteLength(payload);
        if (sensitive.test(payload) || inputBytes >= budget.bytes) {
          throw new Error("原文疑似含凭据或输入超出预算，未发起思考。");
        }
        const run: ThinkRun = {
          ...spec, ...topic, ...(delta && { delta }), kind: task.kind, status: "reserved", version: 1, savedAt: view.now,
          usage: { calls: null, inputBytes, outputBytes: null, elapsedMs: 0 }, communication: "silent",
        };
        view.append(run);
        return { run, task, muted, prior, position: view.position, focusCount: view.focuses.length };
      });
      if (!reservation) return null;

      const { run, task, muted, prior, position, focusCount } = reservation;
      const clock = new AbortController();
      const combined = AbortSignal.any([signal, lifetime, clock.signal]);
      const started = performance.now();
      const timer = setTimeout(() => clock.abort(), budget.timeoutMs);
      let reason: Reason | undefined;
      let result: Proposal | null = null;
      const usage = { ...run.usage, calls: 0 };
      try {
        // A grant can expire during the read and reservation.
        if (!permitted() || combined.aborted) {
          reason = "cancelled";
          throw new Error();
        }
        usage.calls = 1;
        const raw = await invoke(provider, task, combined);
        try {
          result = validate(raw, task.records.length);
          usage.outputBytes = Buffer.byteLength(JSON.stringify(result));
          if (usage.inputBytes + usage.outputBytes > budget.bytes) reason = "budget";
        } catch {
          reason = "invalid";
        }
      } catch {
        reason ??= "failed";
      } finally {
        clearTimeout(timer);
      }
      if (!permitted()) reason = "cancelled";

      const final = storage.research(home, route, "write", view => {
        const last = view.runs.findLast(r => r.id === id);
        if (last?.status !== "reserved" || last.fingerprint !== run.fingerprint) throw new Error("运行预留已失效。");
        usage.elapsedMs = Math.ceil(performance.now() - started);
        if (clock.signal.aborted || performance.now() - started >= budget.timeoutMs) reason = "timeout";
        else if (combined.aborted) reason = "cancelled";
        else if (!samePosition(view.position, position) || view.focuses.length !== focusCount) reason = "conflict";
        const receipt: ThinkRun = {
          ...run, usage, version: 2, savedAt: view.now,
          status: reason ? "stopped" : result ? "completed" : "abstained",
        };
        if (reason) receipt.reason = reason;
        else if (result) assess(receipt, result, prior, muted);
        view.append(receipt);
        return receipt;
      });
      if (final.reason) throw new Error(`${failures[final.reason]}，未采纳结果，未自动重试。`);
      return final;
    },
  };
  return thinking;
}

export const thinking = defineComponent({
  name: "thinking",
  inject: ["storage"],
  apply(ctx) {
    if (!ctx.storage.research) return;
    const lifetime = new AbortController();
    ctx.effect(() => () => lifetime.abort());
    ctx.provide("thinking", service(ctx.storage, lifetime.signal));
  },
});
