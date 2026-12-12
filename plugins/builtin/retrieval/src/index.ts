import { defineComponent } from "@jianzhi/kernel";
import type { Reason, RecordInfo, Retrieval, Storage } from "@jianzhi/protocol";
import { z } from "zod";
import { maxResults, neighbours, select } from "./select.js";
import { context } from "./context.js";
import { assessment } from "./assessment.js";

const instant = z.iso.datetime({ offset: true });

function createRecall(storage: Storage): Retrieval["recall"] {
  return (home, route, query, at, isRef = false) => {
    if (at !== undefined && (!instant.safeParse(at).success || !Number.isFinite(Date.parse(at)))) {
      throw new Error("--at 需要包含时区的 ISO 8601 时间。");
    }
    const asOf = at === undefined ? null : new Date(at).toISOString();
    return storage.read(home, route, asOf, view => {
      const { latest, direct } = select(view, query, isRef);
      const selected = new Map<RecordInfo, Reason>();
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
          const size = selected.size;
          for (const row of neighbours(latest, active)) include(row, "linked");
          if (selected.size === size) break;
        }
      }
      const records = [...selected].map(([row, reason]) => {
        const { id: _localId, ...info } = row;
        const next = latest.get(row.ref);
        return {
          ...info, reason, body: view.body(row.id),
          replacedBySequence: next && next !== row ? next.sequence : null,
        };
      });
      return { ...route, asOf, truncated, records };
    });
  };
}

export const retrieval = defineComponent({
  name: "retrieval",
  inject: ["storage"],
  apply(ctx) {
    const lifetime = new AbortController();
    ctx.effect(() => () => lifetime.abort());
    const service: Retrieval = {
      recall: createRecall(ctx.storage),
      context: context(ctx.storage, lifetime.signal),
      assess: assessment(ctx.storage, lifetime.signal),
    };
    ctx.provide("retrieval", service);
  },
});
