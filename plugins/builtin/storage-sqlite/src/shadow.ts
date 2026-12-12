import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { RevisionLog, ShadowRevision, ShadowView } from "@jianzhi/protocol";
import { reseal, type Restrictions, version } from "./policy.js";
import { revisionTables } from "./schema.js";

const keys = { id: "shadow_revisions", query: "shadow_query", turn: "shadow_turn" } as const;

export function excludeSample(policy: Restrictions, row: ShadowRevision) {
  policy.exclude(keys.id, row.id);
  policy.exclude(keys.query, row.queryHash);
  policy.exclude(keys.turn, row.turnHash);
}

function remove(db: DatabaseSync, streamId: number, policy: Restrictions, sample: ShadowRevision) {
  excludeSample(policy, sample);
  db.prepare("DELETE FROM shadow_revisions WHERE stream_id=? AND topic=?").run(streamId, sample.id);
}

// Each scored row retains the original prediction. Count samples, not versions.
export function pruneSamples(db: DatabaseSync, streamId: number, policy: Restrictions, ref: string) {
  if (version(db) < revisionTables.shadow_revisions) return 0;
  const affected = new Map<string, ShadowRevision>();
  for (const row of db.prepare("SELECT topic,content FROM shadow_revisions WHERE stream_id=?").iterate(streamId)) {
    const sample: ShadowRevision = { ...JSON.parse(String(row.content)), id: String(row.topic) };
    if (sample.dependencies.some(key => key.ref === ref || (key.mindId && policy.has("mind_revisions", key.mindId))) ||
        [sample.baseline, sample.candidate].some(choice => choice &&
        (choice.evidence.ref === ref || (choice.mindId && policy.has("mind_revisions", choice.mindId)))) ||
        (typeof sample.outcome === "object" && sample.outcome?.ref === ref)) {
      affected.set(sample.id, sample);
    }
  }
  for (const sample of affected.values()) remove(db, streamId, policy, sample);
  return affected.size;
}

export function shadowOperations(db: DatabaseSync, streamId: number, policy: Restrictions,
    mode: "read" | "write", log: RevisionLog<ShadowRevision>): Pick<ShadowView, "excluded" | "retire" | "append"> {
  // Only predictions committed before this transaction may be scored.
  const latest = new Map(log.history.map(row => [row.id, structuredClone(row)]));
  return {
    excluded: (key, value) => policy.has(keys[key], value),
    retire(id) {
      if (mode !== "write") throw new Error("历史只读，未清除。");
      const sample = latest.get(id);
      if (!sample || policy.has(keys.id, id)) throw new Error("影子样本不可用。");
      remove(db, streamId, policy, sample);
      reseal(db);
    },
    append(row) {
      if (policy.has(keys.id, row.id) || policy.has(keys.query, row.queryHash) || policy.has(keys.turn, row.turnHash)) {
        throw new Error("该影子样本已被排除。");
      }
      const prior = latest.get(row.id);
      if (row.version === 1) {
        if (prior || row.outcome !== undefined) throw new Error("预测版本冲突或提前提供了结果。");
      } else if (row.version !== 2 || prior?.version !== 1 || row.outcome === undefined ||
          !isDeepStrictEqual(row, { ...prior, version: 2, savedAt: row.savedAt, outcome: row.outcome })) {
        throw new Error("影子样本尚未封存、预测已变化或已经评分。");
      }
      log.append(row);
    },
  };
}
