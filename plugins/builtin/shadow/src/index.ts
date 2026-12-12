import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { defineComponent } from "@jianzhi/kernel";
import { destination, name, type Shadow, type ShadowRevision, type ShadowView, type Storage } from "@jianzhi/protocol";
import { accept, checked, grade, hash, split } from "./entry.js";
import { choose, expected, summarize } from "./compare.js";

function seal(scope: string, row: Omit<ShadowRevision, "seal">) {
  return hash(JSON.stringify([scope, row.id, row.savedAt, row.nonce, row.queryHash, row.turnHash,
    row.algorithm, row.split, row.cutoff, row.baseline, row.candidate, row.dependencies]));
}

function receipt({ id, split, savedAt, seal }: ShadowRevision) {
  return { id, split, savedAt, seal };
}

function result(first: ShadowRevision, scored: ShadowRevision) {
  if (!scored.outcome) throw new Error("尚未评分。");
  const { id, split, seal, baseline, candidate } = first;
  return { id, split, seal, predictedAt: first.savedAt, scoredAt: scored.savedAt,
    baseline, candidate, outcome: scored.outcome };
}

// Verify the original choice and ensure a later grade did not also change it.
// Seals detect mismatched receipts, not tampering by the database owner.
function history(view: ShadowView, scope: string) {
  const samples = new Map<string, { first: ShadowRevision; scored?: ShadowRevision }>();
  for (const row of view.history) {
    const item = samples.get(row.id);
    if (row.version === 1 && !item && !row.outcome && row.seal === seal(scope, row)) {
      samples.set(row.id, { first: row });
    } else if (row.version === 2 && item && !item.scored && row.outcome &&
        isDeepStrictEqual(row, { ...item.first, version: 2, savedAt: row.savedAt, outcome: row.outcome })) {
      item.scored = row;
    } else throw new Error("无法核实影子样本的封存记录。");
  }
  return samples;
}

function sample(view: ShadowView, scope: string, id: string) {
  const item = history(view, scope).get(checked(name, id));
  if (!item) throw new Error("影子样本不可用。");
  return item;
}

function service(storage: Storage): Shadow {
  function log<T>(home: string, scope: string, mode: "read" | "write", run: (view: ShadowView) => T) {
    if (!storage.shadow) throw new Error("存储不支持影子评估。");
    return storage.shadow(home, destination("local", checked(name, scope)), mode, run);
  }
  return {
    predict(home, grant, envelope) {
      const input = accept(grant, envelope);
      if (!input) return { ignored: true };
      const { permit: { scope, id, split }, query, queryHash, turnHash } = input;
      return log(home, scope, "write", view => {
        if (view.excluded("id", id) || view.excluded("turn", turnHash) || view.excluded("query", queryHash) ||
            view.history.some(row => row.id === id || row.queryHash === queryHash || row.turnHash === turnHash)) {
          throw new Error("样本标识、输入或轮次已使用或已排除，不能重复评估或换组。");
        }
        const proposal = {
          id, split, version: 1 as const, savedAt: view.now, cutoff: view.position.sequence,
          algorithm: "literal-confirmed-v1" as const, nonce: randomUUID(), queryHash, turnHash,
          ...choose(scope, view, query),
        };
        const first = { ...proposal, seal: seal(scope, proposal) };
        view.append(first);
        return receipt(first);
      });
    },
    show(home, scope, id) {
      return log(home, scope, "read", view => {
        const { first, scored } = sample(view, scope, id);
        return scored ? result(first, scored) : receipt(first);
      });
    },
    score(home, input) {
      const { id, scope, seal, outcome } = checked(grade, input);
      return log(home, scope, "write", view => {
        const { first, scored } = sample(view, scope, id);
        if (scored || first.seal !== seal) throw new Error("封存凭据不匹配或该样本已经评分。");
        const truth = typeof outcome === "string" ? outcome :
          expected(scope, view, first, outcome.ref, outcome.sequence);
        const next = { ...first, version: 2 as const, savedAt: view.now, outcome: truth };
        view.append(next);
        return result(first, next);
      });
    },
    report(home, scope, group) {
      const selected = checked(split, group);
      return log(home, scope, "read", view => {
        const records = [...history(view, scope).values()];
        return summarize(selected, records.map(pair => pair.scored ?? pair.first));
      });
    },
    forget(home, scope, id) {
      log(home, scope, "write", view => view.retire(checked(name, id)));
    },
  };
}

export const shadow = defineComponent({
  name: "shadow",
  inject: ["storage"],
  apply(ctx) {
    if (ctx.storage.shadow) ctx.provide("shadow", service(ctx.storage));
  },
});
