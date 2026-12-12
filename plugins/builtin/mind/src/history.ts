import { destination, name, sensitive, type Candidate, type Journal, type Mind, type Revision,
  type Route, type Storage } from "@jianzhi/protocol";
import { check, cutoff } from "./evidence.js";
import { checkParent, review } from "./review.js";

function claim({ domain, kind, text, evidence, interval, basedOn }: Candidate): Candidate {
  return { domain, kind, text, evidence, ...(basedOn ? { basedOn } : {}), ...(interval ? { interval } : {}) };
}

export function commit(view: Journal, route: Route, id: string, expected: number, input: unknown,
    options: Pick<Revision, "confirmed" | "restoredFrom" | "model"> = {}) {
  if (!name.safeParse(id).success || sensitive.test(id) || !Number.isSafeInteger(expected) || expected < 0) {
    throw new Error("认知标识或预期版本无效。");
  }
  const checked = check(view, route, input, view.now);
  const last = view.history.findLast(r => r.id === id);
  checkParent(view, id, checked);
  if (last && last.confirmed === options.confirmed && JSON.stringify(claim(last)) === JSON.stringify(claim(checked))) return last;
  if (expected !== (last?.version ?? 0)) throw new Error("认知版本冲突，请重新审视。");
  if (last && (last.domain !== checked.domain || JSON.stringify(last.interval) !== JSON.stringify(checked.interval))) {
    throw new Error("领域或适用区间不同，请使用独立标识。");
  }
  if (last?.confirmed && !options.confirmed) throw new Error("候选不能取代已确认判断。");
  if (last && !options.restoredFrom && checked.evidence.sequence < last.evidence.sequence) {
    throw new Error("旧依据不能取代新决定。");
  }
  const revision: Revision = { ...checked, ...options, id, version: expected + 1, savedAt: view.now };
  view.append(revision);
  return revision;
}

export function historyService(storage: Storage): Pick<Mind, "review" | "confirm" | "history" | "save" | "restore"> {
  function journal<T>(home: string, route: Route, mode: "read" | "write", action: (v: Journal) => T) {
    destination(route.source, route.scope);
    if (!storage.journal) throw new Error("当前存储不支持认知历史。");
    return storage.journal(home, route, mode, action);
  }
  return {
    review(home, route, at) {
      const time = cutoff(at);
      return journal(home, route, "read", view => review(view, time));
    },
    confirm(home, scope, id, expected, { text, ref, sequence, interval }) {
      const route = destination("local", scope);
      return journal(home, route, "write", view => {
        const row = view.rows.find(r => r.ref === ref && r.sequence === sequence);
        if (!row) throw new Error("未找到指定的本地记录。");
        const evidence = { ...route, instance: view.instance, ref, sequence, eventKey: row.eventKey };
        return commit(view, route, id, expected, {
          domain: "personal", kind: "observation", text, evidence, ...(interval ? { interval } : {}),
        }, { confirmed: true });
      });
    },
    history(home, route, at) {
      const time = cutoff(at);
      return journal(home, route, "read", view => view.history.filter(r => r.savedAt <= time));
    },
    save(home, route, id, expected, input) {
      return journal(home, route, "write", view => commit(view, route, id, expected, input));
    },
    restore(home, route, id, expected, version) {
      return journal(home, route, "write", view => {
        const old = view.history.find(r => r.id === id && r.version === version);
        if (!old || version >= expected) throw new Error("请指定已有旧版本。");
        return commit(view, route, id, expected, claim(old), {
          restoredFrom: version, ...(old.confirmed ? { confirmed: true } : {}), ...(old.model ? { model: old.model } : {}),
        });
      });
    },
  };
}
