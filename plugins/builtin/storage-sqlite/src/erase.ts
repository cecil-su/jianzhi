import type { DatabaseSync } from "node:sqlite";
import { name, sensitive, type Privacy, type PrivacyCounts, type Route, type ThinkRun } from "@jianzhi/protocol";
import { withMemory } from "./database.js";
import { pruneDerived } from "./lineage.js";
import { reseal, restrictions, upgrade, type Restrictions, version } from "./policy.js";
import { pruneSamples } from "./shadow.js";
import { revisionTables, type RevisionTable } from "./schema.js";

function streamId(db: DatabaseSync, route: Route) {
  const row = db.prepare("SELECT id FROM streams WHERE source=? AND scope=?").get(route.source, route.scope);
  if (!row) throw new Error("该范围没有可清除的本地记录。");
  return Number(row.id);
}

function unindex(db: DatabaseSync, id: number, ref: string | null) {
  db.exec("INSERT INTO records_fts(records_fts,rank) VALUES('secure-delete',1)");
  db.prepare(`DELETE FROM records_fts WHERE rowid IN
    (SELECT id FROM records WHERE stream_id=? AND (? IS NULL OR ref=?))`).run(id, ref, ref);
  db.exec("INSERT INTO records_fts(records_fts) VALUES('integrity-check')");
}

// Preserve the source cursor and sequence of an empty event. The external
// append-only prefix still verifies, but no historical query can read its body.
export function eraseRef(db: DatabaseSync, id: number, ref: string, policy: Restrictions): PrivacyCounts {
  const counts = pruneDerived(db, id, ref, (table, topic, origin) => {
    policy.exclude(table, topic);
    if (origin) policy.exclude("origin", origin);
    if (table === "think_runs") {
      const row = db.prepare(`SELECT content FROM think_runs
        WHERE stream_id=? AND topic=? ORDER BY version DESC LIMIT 1`).get(id, topic);
      const run = JSON.parse(String(row?.content)) as ThinkRun;
      if (run.usage.calls !== 0) policy.exclude("attempt", run.fingerprint);
    }
  });
  const shadow = pruneSamples(db, id, policy, ref);
  unindex(db, id, ref);
  const removed = db.prepare("DELETE FROM records WHERE stream_id=? AND ref=?").run(id, ref);
  db.prepare(`UPDATE records SET related=(SELECT json_group_array(value) FROM json_each(related) WHERE value<>?)
    WHERE stream_id=? AND EXISTS (SELECT 1 FROM json_each(related) WHERE value=?)`).run(ref, id, ref);
  policy.exclude("ref", ref);
  return { records: Number(removed.changes), ...counts, ...(shadow && { shadow }) };
}

export function eraseStream(db: DatabaseSync, id: number): PrivacyCounts {
  unindex(db, id, null);
  function clear(table: RevisionTable | "records" | "events") {
    return Number(db.prepare(`DELETE FROM ${table} WHERE stream_id=?`).run(id).changes);
  }
  let shadow = 0;
  if (version(db) >= revisionTables.shadow_revisions) {
    shadow = Number(db.prepare("SELECT count(DISTINCT topic) AS n FROM shadow_revisions WHERE stream_id=?").get(id)?.n);
    clear("shadow_revisions");
  }
  const counts = {
    ...(shadow && { shadow }),
    mind: clear("mind_revisions"), focus: clear("focus_revisions"),
    thinking: clear("think_runs"), records: clear("records"),
  };
  clear("events");
  db.prepare("DELETE FROM streams WHERE id=?").run(id);
  return counts;
}

function change<T>(home: string, route: Route, action: (db: DatabaseSync, policy: Restrictions) => T) {
  return withMemory(home, true, db => {
    upgrade(db);
    const result = action(db, restrictions(db, route));
    reseal(db);
    return result;
  });
}

export const erase: Pick<Privacy, "revoke" | "forget" | "purge"> = {
  revoke(home, route) {
    return change(home, route, (_db, policy) => {
      policy.exclude("revoke");
      return { revoked: true as const };
    });
  },
  forget(home, route, ref, sequence) {
    if (!name.safeParse(ref).success || sensitive.test(ref) || !Number.isSafeInteger(sequence) || sequence < 1) {
      throw new Error("请核对要遗忘的引用与序号。");
    }
    return change(home, route, (db, policy) => {
      const id = streamId(db, route);
      const row = db.prepare("SELECT max(sequence) AS latest FROM records WHERE stream_id=? AND ref=?").get(id, ref);
      if (row?.latest !== sequence) throw new Error("未找到该引用或序号已变化，没有清除。");
      return eraseRef(db, id, ref, policy);
    });
  },
  purge(home, route) {
    return change(home, route, (db, policy) => {
      if (!policy.has("revoke")) throw new Error("清除整个范围前请先撤权。");
      const counts = eraseStream(db, streamId(db, route));
      policy.exclude("purge");
      return counts;
    });
  },
};
