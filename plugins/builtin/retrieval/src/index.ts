import { defineComponent } from "@jianzhi/kernel";
import { normalize, sensitive, type Reason, type RecordInfo, type Retrieval, type Storage } from "@jianzhi/protocol";
import { z } from "zod";

const instant = z.iso.datetime({ offset: true });
const maxResults = 20;

function createRecall(storage: Storage): Retrieval["recall"] {
  return (home, route, query, at, isRef = false) => {
    const needle = normalize(query.trim());
    if (!needle || needle.length > 256) throw new Error("检索内容需要 1–256 个字符。");
    if (at !== undefined && (!instant.safeParse(at).success || !Number.isFinite(Date.parse(at)))) {
      throw new Error("--at 需要包含时区的 ISO 8601 时间。");
    }
    const asOf = at === undefined ? null : new Date(at).toISOString();
    return storage.read(home, route, asOf, view => {
      const rows = view.rows;
      const latest = new Map<string, RecordInfo>();
      for (const row of rows) if (!latest.has(row.ref)) latest.set(row.ref, row);

      const candidates = isRef ? null : view.candidates(needle);
      const read = (row: RecordInfo) => view.body(row.id);
      const selected = new Map<RecordInfo, Reason>();
      const direct = new Map<string, RecordInfo>();
      for (const row of rows) {
        if (row.kind === "removed" || direct.has(row.ref)) continue;
        if (isRef ? row.ref === query.trim() :
            ((!candidates || candidates.has(row.id)) && normalize(read(row)).includes(needle))) {
          direct.set(row.ref, row);
        }
      }
      // Present a matching historical revision together with the current
      // version or tombstone. Never let a result cap hide its replacement.
      let truncated = false;
      for (const row of direct.values()) {
        const current = latest.get(row.ref);
        if (!current) continue;
        if (selected.size + (current === row ? 1 : 2) > maxResults) {
          truncated = true;
          break;
        }
        selected.set(row, "match");
        if (current !== row) selected.set(current, "revision");
      }
      function include(row: RecordInfo, reason: Reason) {
        if (selected.has(row)) return;
        if (selected.size < maxResults) selected.set(row, reason);
        else truncated = true;
      }
      if (selected.size) {
        // Only explicit relationships, at most two hops.
        // A superseded relationship cannot justify a new link today.
        for (let hop = 0; hop < 2; hop++) {
          const active = [...selected.keys()].filter(r => r.kind !== "removed" && latest.get(r.ref) === r);
          const refs = new Set(active.map(r => r.ref));
          const related = new Set(active.flatMap(r => r.related));
          const size = selected.size;
          for (const row of latest.values()) {
            if (row.kind === "removed") continue;
            if (related.has(row.ref) || row.related.some(ref => refs.has(ref))) include(row, "linked");
          }
          if (selected.size === size) break;
        }
      }
      const records = [...selected].map(([row, reason]) => {
        const { id: _localId, ...info } = row;
        const next = latest.get(row.ref);
        return {
          ...info, reason, body: read(row),
          replacedBySequence: next && next !== row ? next.sequence : null,
        };
      });
      if (records.some(r => sensitive.test(r.body.normalize("NFKC")))) throw new Error("资料疑似含凭据，已停止。");
      return { source: route.source, scope: route.scope, asOf, truncated, records };
    });
  };
}

export const retrieval = defineComponent({
  name: "retrieval",
  inject: ["storage"],
  apply(ctx) {
    const service: Retrieval = { recall: createRecall(ctx.storage) };
    ctx.provide("retrieval", service);
  },
});
