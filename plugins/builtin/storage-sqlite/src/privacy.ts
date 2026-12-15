import type { DatabaseSync } from "node:sqlite";
import { name, sensitive, type Privacy, type Route } from "@jianzhi/protocol";
import { clearEpisodes } from "./episodes.js";
import { status, withMemory } from "./database.js";
import { authorize, exclude, key, policy, reseal, setState, upgrade } from "./policy.js";

function streamId(db: DatabaseSync, route: Route) {
  const row = db.prepare("SELECT id FROM streams WHERE source=? AND scope=?").get(route.source, route.scope);
  if (!row) throw new Error("该范围没有本地资料。");
  return Number(row.id);
}

// A handoff summarizes a whole prefix, not individual statements. Do not try
// to redact free text selectively. Keep empty events for source prefix checks.
export function erase(db: DatabaseSync, id: number, ref: string | null) {
  const episodeRevisions = clearEpisodes(db, id);
  const handoffs = db.prepare("DELETE FROM handoffs WHERE stream_id=?").run(id).changes;
  db.exec("INSERT INTO records_fts(records_fts,rank) VALUES('secure-delete',1)");
  db.prepare(`DELETE FROM records_fts WHERE rowid IN
    (SELECT id FROM records WHERE stream_id=? AND (? IS NULL OR ref=?))`).run(id, ref, ref);
  const records = db.prepare("DELETE FROM records WHERE stream_id=? AND (? IS NULL OR ref=?)").run(id, ref, ref).changes;
  if (ref === null) {
    db.prepare("DELETE FROM events WHERE stream_id=?").run(id);
    db.prepare("DELETE FROM streams WHERE id=?").run(id);
  } else {
    db.prepare(`UPDATE records SET related=(SELECT json_group_array(value) FROM json_each(related) WHERE value<>?)
      WHERE stream_id=? AND EXISTS (SELECT 1 FROM json_each(related) WHERE value=?)`).run(ref, id, ref);
  }
  db.exec("INSERT INTO records_fts(records_fts) VALUES('integrity-check')");
  return { records: Number(records), handoffs: Number(handoffs), ...(episodeRevisions ? { episodeRevisions } : {}) };
}

function change<T>(home: string, route: Route, action: (db: DatabaseSync) => T) {
  key(route);
  return withMemory(home, true, db => {
    upgrade(db);
    const result = action(db);
    reseal(db);
    return result;
  });
}

export const controls: Omit<Privacy, "backup" | "restore"> = {
  status(home, route) {
    key(route);
    if (status(home).schemaVersion === 1) return { state: "active" };
    return withMemory(home, false, db => ({ state: policy(db, route).state }));
  },
  bind(home, route) {
    key(route);
    const expectedAccess = status(home).schemaVersion === 1 ? "initial"
      : withMemory(home, false, db => authorize(db, route));
    return { source: route.source, scope: route.scope, expectedAccess };
  },
  change(home, route, action) {
    return change(home, route, db => {
      const before = policy(db, route).state;
      if (before === "revoked" || before === "purged") throw new Error("已撤权的范围不能重新启用。");
      const state = action === "pause" && before === "active" ? "paused"
        : action === "unpause" && before === "paused" ? "active" : action === "revoke" ? "revoked" : null;
      if (!state) throw new Error("请核对当前状态及操作。");
      setState(db, route, state);
      return { state };
    });
  },
  forget(home, route, ref, sequence) {
    if (!name.safeParse(ref).success || sensitive.test(ref) || !Number.isSafeInteger(sequence) || sequence < 1) {
      throw new Error("请核对引用与最新序号。");
    }
    return change(home, route, db => {
      const id = streamId(db, route);
      const row = db.prepare("SELECT max(sequence) AS latest FROM records WHERE stream_id=? AND ref=?").get(id, ref);
      if (row?.latest !== sequence) throw new Error("未找到该引用或序号已变化，没有清除。");
      setState(db, route, policy(db, route).state);
      exclude(db, route, ref);
      return erase(db, id, ref);
    });
  },
  purge(home, route, confirmation) {
    if (confirmation !== route.scope) throw new Error("清除确认与范围不一致。");
    return change(home, route, db => {
      if (policy(db, route).state !== "revoked") throw new Error("清除范围前请先撤权。");
      const result = erase(db, streamId(db, route), null);
      setState(db, route, "purged");
      return result;
    });
  },
};
