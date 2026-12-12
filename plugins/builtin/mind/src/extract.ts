import { destination, name, samePosition, sensitive, type Journal, type Mind, type Storage } from "@jianzhi/protocol";
import { z } from "zod";
import { candidate, check, citation } from "./evidence.js";
import { commit } from "./history.js";

const request = z.strictObject({
  id: name, domain: candidate.shape.domain, expected: z.int().nonnegative(), model: name, evidence: citation,
});
const response = z.strictObject({ text: candidate.shape.text }).nullable();

// A trusted host selects one revision and one destination. A provider can
// abstain or propose text, never choose its evidence, author or target.
export function extraction(storage: Storage, lifetime: AbortSignal): Mind["extract"] {
  return async (home, route, input, provider, policy) => {
    const stream = destination(route.source, route.scope);
    const parsed = request.safeParse(input);
    if (!storage.journal || !parsed.success || sensitive.test(JSON.stringify(parsed.data))) {
      throw new Error("提取请求无效或存储不支持。");
    }
    const spec = parsed.data;
    const { id, domain, model, evidence, expected } = spec;
    const { propose } = provider;
    const { signal, permits } = policy;

    function authorize() {
      if (lifetime.aborted || signal.aborted || policy.signal !== signal || provider.model !== model ||
          provider.propose !== propose || policy.permits !== permits ||
          policy.permits(structuredClone(spec)) !== true) {
        throw new Error("提取未获本次许可或许可已失效。");
      }
    }
    function verify(view: Journal) {
      const last = view.history.findLast(r => r.id === id);
      if ((last?.version ?? 0) !== expected || last?.confirmed ||
          (last && (last.domain !== domain || last.interval || last.basedOn || last.evidence.sequence > evidence.sequence))) {
        throw new Error("提取目标已确认、不适用或版本冲突。");
      }
      const row = view.rows.find(r => r.ref === evidence.ref && r.sequence === evidence.sequence);
      if (!row) throw new Error("提取依据不可见。");
      const text = view.body(row.id);
      check(view, stream, { domain, kind: "observation", text, evidence }, view.now);
      return text;
    }

    authorize();
    const before = storage.journal(home, stream, "read", view => ({
      quote: verify(view), position: view.position,
    }));
    // No open transaction while waiting. Only the selected quote crosses the boundary.
    let raw: unknown;
    try {
      raw = await propose.call(provider, before.quote);
    } catch {
      throw new Error("提取失败，未保存或重试。");
    }
    const result = response.safeParse(raw);
    if (!result.success) throw new Error("提取结果无效。");
    const proposal = result.data;
    authorize();
    if (!proposal) return null;
    return storage.journal(home, stream, "write", view => {
      if (!samePosition(before.position, view.position) || verify(view) !== before.quote) {
        throw new Error("经历流已变化，提取结果已丢弃。");
      }
      return commit(view, stream, id, expected, { domain, kind: "inference", evidence, text: proposal.text }, { model });
    });
  };
}
