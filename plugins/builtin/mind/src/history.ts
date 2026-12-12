import { destination, name, sensitive, type Candidate, type Journal, type Mind, type Revision,
  type Route, type Storage } from "@jianzhi/protocol";
import { check, cutoff } from "./evidence.js";

function claim({ domain, kind, text, evidence, interval }: Candidate): Candidate {
  return { domain, kind, text, evidence, ...(interval ? { interval } : {}) };
}

function commit(view: Journal, route: Route, id: string, expected: number, input: unknown, restoredFrom?: number) {
  if (!name.safeParse(id).success || sensitive.test(id)) throw new Error("认知标识无效。");
  const checked = check(view, route, input, view.now);
  const last = view.history.findLast(r => r.id === id);
  if (last && JSON.stringify(claim(last)) === JSON.stringify(claim(checked))) return last;
  if (expected !== (last?.version ?? 0)) throw new Error("认知版本冲突，请重新审视。");
  if (last && (last.domain !== checked.domain || JSON.stringify(last.interval) !== JSON.stringify(checked.interval))) {
    throw new Error("领域或适用区间不同，请使用独立标识。");
  }
  const revision: Revision = { ...checked, id, version: expected + 1, savedAt: view.now };
  if (restoredFrom !== undefined) revision.restoredFrom = restoredFrom;
  view.append(revision);
  return revision;
}

export function historyService(storage: Storage): Pick<Mind, "history" | "save" | "restore"> {
  function journal<T>(home: string, route: Route, mode: "read" | "write", action: (v: Journal) => T) {
    destination(route.source, route.scope);
    if (!storage.journal) throw new Error("当前存储不支持认知历史。");
    return storage.journal(home, route, mode, action);
  }
  return {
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
        return commit(view, route, id, expected, claim(old), version);
      });
    },
  };
}
