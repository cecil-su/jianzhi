import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Source } from "../adapters/steward.js";
import { status, withMemory } from "../storage/database.js";
import { project } from "./records.js";
import { pairs } from "./search.js";

const conflict = "来源身份、历史或版本变化，未写入。请核实来源和数据目录。";

function cursor(db: DatabaseSync, source: string, taskId: number) {
  const first = db.prepare("SELECT source FROM steward_cursors LIMIT 1").get();
  if (first && first.source !== source) throw new Error(conflict);
  const row = db.prepare("SELECT * FROM steward_cursors WHERE task_id = ?").get(taskId);
  if (!row) return;
  return {
    version: Number(row.version), sequence: Number(row.sequence),
    createdAt: String(row.created_at), digest: String(row.digest),
  };
}

function digest(events: ReturnType<typeof project>) {
  return createHash("sha256").update(JSON.stringify(events)).digest("hex");
}

export function sync(home: string, source: Source, taskId: number) {
  const before = status(home).schemaVersion === 1
    ? undefined : withMemory(home, false, db => cursor(db, source.identity, taskId));
  const header = source.current(taskId);
  if (header.id !== taskId || (before && (header.createdAt !== before.createdAt || header.version < before.version))) {
    throw new Error(conflict);
  }
  if (before && header.version === before.version) {
    return { taskId, version: header.version, sequence: before.sequence, addedEvents: 0, addedRecords: 0 };
  }
  const snapshot = source.snapshot(taskId);
  const { id, version, createdAt } = snapshot.task;
  if (id !== taskId || createdAt !== header.createdAt || version !== header.version) throw new Error(conflict);
  const all = project(snapshot);
  if (before && (all.length <= before.sequence || digest(all.slice(0, before.sequence)) !== before.digest)) {
    throw new Error(conflict);
  }
  const fingerprint = digest(all);
  const pending = all.slice(before?.sequence ?? 0).map(event => ({
    ...event, entries: event.entries.map(item => ({
      ...item, terms: pairs(item.body).join(" "),
    })),
  }));
  return withMemory(home, true, db => {
    const live = cursor(db, source.identity, taskId);
    if (live?.version !== before?.version || live?.digest !== before?.digest) throw new Error(conflict);
    const learnedAt = new Date().toISOString();
    db.prepare(`INSERT INTO steward_cursors(task_id,source,created_at,version,sequence,digest)
      VALUES(?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET
      version=excluded.version, sequence=excluded.sequence, digest=excluded.digest`)
      .run(taskId, source.identity, createdAt, version, all.length, fingerprint);
    const event = db.prepare(`INSERT INTO events(task_id,sequence,history_id,change_type,occurred_at,visible_at,learned_at)
      VALUES(?,?,?,?,?,?,?)`);
    const record = db.prepare("INSERT INTO records(task_id,sequence,ref,kind,body,related) VALUES(?,?,?,?,?,?)");
    const index = db.prepare("INSERT INTO records_fts(rowid,terms) VALUES(?,?)");
    let addedRecords = 0;
    for (const e of pending) {
      event.run(taskId, e.sequence, e.id, e.changeType, e.occurredAt, e.visibleAt, learnedAt);
      for (const item of e.entries) {
        const row = record.run(taskId, e.sequence, item.ref, item.kind, item.body, JSON.stringify(item.related));
        if (item.terms) index.run(row.lastInsertRowid, item.terms);
        addedRecords++;
      }
    }
    return { taskId, version, sequence: all.length, addedEvents: pending.length, addedRecords };
  });
}
