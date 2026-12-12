import type { DatabaseSync } from "node:sqlite";
import { defineComponent } from "@jianzhi/kernel";
import type { Batch, FocusRevision, ReadView, Revision, RevisionLog, Route, Storage, ThinkRun } from "@jianzhi/protocol";
import { z } from "zod";
import { initialize, status, withMemory } from "./database.js";
import { revisionSchema, type RevisionTable, revisionTables } from "./schema.js";
import { pairs } from "./search.js";

const metadata = z.object({
  id: z.number(), ref: z.string(), kind: z.string(), sequence: z.number(),
  related: z.string().transform(s => z.array(z.string()).parse(JSON.parse(s))),
  eventKey: z.string(), occurredAt: z.string(), visibleAt: z.string(), learnedAt: z.string(),
});

function find(db: DatabaseSync, { source, scope }: Route) {
  const row = db.prepare("SELECT * FROM streams WHERE source=? AND scope=?").get(source, scope);
  if (!row) return null;
  return {
    instance: String(row.instance), revision: Number(row.revision),
    sequence: Number(row.sequence), digest: String(row.digest),
  };
}

function insertBatch(db: DatabaseSync, route: Route, offset: number, batch: Batch) {
  const { instance, revision, digest: fingerprint, events: pending } = batch;
  const learnedAt = new Date().toISOString();
  const sequence = offset + pending.length;
  const stream = db.prepare(`INSERT INTO streams(source,scope,instance,revision,sequence,digest)
    VALUES(?,?,?,?,?,?) ON CONFLICT(source,scope) DO UPDATE SET
    revision=excluded.revision, sequence=excluded.sequence, digest=excluded.digest RETURNING id`)
    .get(route.source, route.scope, instance, revision, sequence, fingerprint);
  if (!stream) throw new Error("无法更新经历流。");
  const streamId = Number(stream.id);
  let visibleAt = String(db.prepare("SELECT visible_at FROM events WHERE stream_id=? AND sequence=?")
    .get(streamId, offset)?.visible_at ?? "");
  const insert = db.prepare(`INSERT INTO events(stream_id,sequence,event_key,occurred_at,visible_at,learned_at)
    VALUES(?,?,?,?,?,?)`);
  const record = db.prepare("INSERT INTO records(stream_id,sequence,ref,kind,body,related) VALUES(?,?,?,?,?,?)");
  const index = db.prepare("INSERT INTO records_fts(rowid,terms) VALUES(?,?)");
  let addedRecords = 0;
  for (const e of pending) {
    if (e.occurredAt > visibleAt) visibleAt = e.occurredAt;
    if (e.availableAt && e.availableAt > visibleAt) visibleAt = e.availableAt;
    insert.run(streamId, ++offset, e.key, e.occurredAt, visibleAt, learnedAt);
    for (const item of e.entries) {
      const row = record.run(streamId, offset, item.ref, item.kind, item.body, JSON.stringify(item.related));
      const terms = pairs(item.body).join(" ");
      if (terms) index.run(row.lastInsertRowid, terms);
      addedRecords++;
    }
  }
  return { ...route, revision, sequence, addedEvents: pending.length, addedRecords };
}

function snapshot(db: DatabaseSync, route: Route, asOf: string | null) {
  const stream = db.prepare("SELECT id,instance FROM streams WHERE source=? AND scope=?").get(route.source, route.scope);
  if (!stream) throw new Error("该来源和范围尚无经历。");
  const streamId = Number(stream.id);
  const rows = db.prepare(`SELECT r.id,r.ref,r.kind,r.sequence,r.related,e.event_key AS eventKey,
      e.occurred_at AS occurredAt,e.visible_at AS visibleAt,e.learned_at AS learnedAt
    FROM records r JOIN events e USING(stream_id,sequence)
    WHERE r.stream_id=? AND (? IS NULL OR e.visible_at<=?) ORDER BY r.sequence DESC,r.id DESC`)
    .all(streamId, asOf, asOf).map(row => metadata.parse(row));
  const body = db.prepare(`SELECT r.body FROM records r JOIN events e USING(stream_id,sequence)
    WHERE r.stream_id=? AND r.id=? AND (? IS NULL OR e.visible_at<=?)`);
  const view: ReadView = {
    instance: String(stream.instance),
    rows,
    body(id) {
      const value = body.get(streamId, id, asOf, asOf)?.body;
      if (typeof value !== "string") throw new Error("记录正文不可用。");
      return value;
    },
    candidates(needle) {
      const terms = pairs(needle).slice(0, 16).map(term => `"${term}"`).join(" AND ");
      return terms ? new Set(db.prepare(`SELECT r.id FROM records_fts
        JOIN records r ON r.id=records_fts.rowid JOIN events e USING(stream_id,sequence)
        WHERE records_fts MATCH ? AND r.stream_id=? AND (? IS NULL OR e.visible_at<=?)`)
        .all(terms, streamId, asOf, asOf).map(row => Number(row.id))) : null;
    },
  };
  return { streamId, view };
}

// The table is selected by the built-in service, never from user input.
function revisionLog<R extends { id: string; version: number; savedAt: string }>(
    db: DatabaseSync, table: RevisionTable, route: Route, mode: "read" | "write") {
  const now = new Date().toISOString();
  const { streamId, view } = snapshot(db, route, now);
  const position = find(db, route);
  if (!position) throw new Error("经历流不可用。");
  let schemaVersion = Number(db.prepare("PRAGMA user_version").get()?.user_version);

  function load<T>(source: RevisionTable): T[] {
    if (schemaVersion < revisionTables[source]) return [];
    return db.prepare(`SELECT topic,version,saved_at,content FROM ${source}
      WHERE stream_id=? ORDER BY saved_at,rowid`).all(streamId).map(row => ({
        ...JSON.parse(String(row.content)), id: String(row.topic),
        version: Number(row.version), savedAt: String(row.saved_at),
      }));
  }

  const history = load<R>(table);
  const log: RevisionLog<R> = {
    ...view, position, now, history,
    append({ id, version, savedAt, ...content }) {
      if (mode !== "write" || savedAt !== now || (history.at(-1)?.savedAt ?? "") > now) {
        throw new Error("历史只读或本地时钟回退，未保存。");
      }
      if (schemaVersion < revisionTables[table]) {
        db.exec(revisionSchema(schemaVersion, table));
        schemaVersion = revisionTables[table];
      }
      db.prepare(`INSERT INTO ${table} VALUES(?,?,?,?,?)`)
        .run(streamId, id, version, now, JSON.stringify(content));
    },
  };
  return { log, load };
}

const storage: Storage = {
  initialize,
  status,
  cursor(home, route) {
    if (status(home).schemaVersion === 1) return null;
    return withMemory(home, false, db => find(db, route));
  },
  append(home, route, plan) {
    return withMemory(home, true, db => {
      const current = find(db, route);
      const exists = db.prepare(`SELECT 1 FROM records r JOIN streams s ON s.id=r.stream_id
        WHERE s.source=? AND s.scope=? AND r.ref=? LIMIT 1`);
      const batch = plan({ current, has: ref => !!exists.get(route.source, route.scope, ref) });
      return insertBatch(db, route, current?.sequence ?? 0, batch);
    });
  },
  read(home, route, asOf, select) {
    return withMemory(home, false, db => select(snapshot(db, route, asOf).view));
  },
  journal(home, route, mode, action) {
    return withMemory(home, mode === "write", db =>
      action(revisionLog<Revision>(db, "mind_revisions", route, mode).log));
  },
  focusLog(home, route, mode, action) {
    return withMemory(home, mode === "write", db =>
      action(revisionLog<FocusRevision>(db, "focus_revisions", route, mode).log));
  },
  research(home, route, mode, action) {
    return withMemory(home, mode === "write", db => {
      // Keep permission state, evidence, and run reservations on one SQLite snapshot.
      const { log: { history: runs, ...view }, load } = revisionLog<ThinkRun>(db, "think_runs", route, mode);
      return action({ ...view, runs, focuses: load<FocusRevision>("focus_revisions") });
    });
  },
};

export const sqlite = defineComponent({
  name: "storage-sqlite",
  apply(ctx) {
    ctx.provide("storage", storage);
  },
});
