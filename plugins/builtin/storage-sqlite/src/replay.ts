import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { FocusRevision, ShadowRevision, ThinkRun } from "@jianzhi/protocol";
import { eraseRef, eraseStream } from "./erase.js";
import { excludeSample } from "./shadow.js";
import { isolation, reseal, restrictions, type Restrictions, version } from "./policy.js";
import { revisionTables, type RevisionTable } from "./schema.js";

type Stream = { id: number; source: string; scope: string; instance: string };
function streams(db: DatabaseSync) {
  return db.prepare("SELECT id,source,scope,instance FROM streams").all().map(row => ({
    id: Number(row.id), source: String(row.source), scope: String(row.scope), instance: String(row.instance),
  }));
}

export function omitRevoked(db: DatabaseSync) {
  for (const stream of streams(db)) {
    const policy = restrictions(db, stream);
    if (policy.has("purge") || policy.has("revoke")) eraseStream(db, stream.id);
  }
}

function latest<T>(db: DatabaseSync, table: RevisionTable, id: number | undefined) {
  const items = new Map<string, { version: number; data: T }>();
  if (id === undefined || version(db) < revisionTables[table]) return items;
  for (const row of db.prepare(`SELECT topic,version,content FROM ${table}
    WHERE stream_id=? ORDER BY version`).iterate(id)) {
    items.set(String(row.topic), { version: Number(row.version), data: JSON.parse(String(row.content)) });
  }
  return items;
}

// A later inbox pull must not silently erase a commitment or prompt twice.
// Only replay control history that introduces no new evidence or free text.
function controls(current: DatabaseSync, restored: DatabaseSync, id: number, topic: string, after: number) {
  const rows = current.prepare(`SELECT version,saved_at,content FROM focus_revisions
    WHERE stream_id=? AND topic=? AND version>? ORDER BY version`).all(id, topic, after);
  const safe = new Set(["inbox", "pause", "resume", "mute", "unmute", "dismiss", "archive"]);
  if (!rows.length || rows.some((r, i) => r.version !== after + i + 1 ||
      !safe.has((JSON.parse(String(r.content)) as FocusRevision).action))) return false;
  const add = restored.prepare("INSERT INTO focus_revisions VALUES(?,?,?,?,?)");
  for (const row of rows) add.run(id, topic, row.version!, row.saved_at!, row.content!);
  return true;
}

function overlay(current: DatabaseSync, restored: DatabaseSync, stream: Stream, old: Stream | undefined,
    policy: Restrictions) {
  const { id } = stream;
  const oldFocus = latest<FocusRevision>(restored, "focus_revisions", old?.id);
  for (const [topic, { version, data }] of latest<FocusRevision>(current, "focus_revisions", id)) {
    const before = oldFocus.get(topic)?.version;
    if (before === version || (before && controls(current, restored, id, topic, before))) continue;
    policy.exclude("origin", data.origin.ref);
    policy.exclude("focus_revisions", topic);
  }
  const oldRuns = latest<ThinkRun>(restored, "think_runs", old?.id);
  for (const [topic, { data }] of latest<ThinkRun>(current, "think_runs", id)) {
    if (oldRuns.has(topic)) continue;
    policy.exclude("think_runs", topic);
    if (data.usage.calls !== 0) policy.exclude("attempt", data.fingerprint);
  }
  for (const [topic, { data }] of oldRuns) {
    if (data.focusId && policy.has("focus_revisions", data.focusId)) policy.exclude("think_runs", topic);
  }
  // A snapshot taken before scoring must not permit a second verdict. An
  // older v7 image may have no samples at all but still needs these markers.
  const samples = latest<ShadowRevision>(restored, "shadow_revisions", old?.id);
  for (const [topic, live] of latest<ShadowRevision>(current, "shadow_revisions", id)) {
    const previous = samples.get(topic);
    if (!isDeepStrictEqual(live, previous)) {
      excludeSample(policy, { ...live.data, id: topic });
      if (previous) excludeSample(policy, { ...previous.data, id: topic });
    }
    samples.delete(topic);
  }
  for (const [topic, previous] of samples) excludeSample(policy, { ...previous.data, id: topic });
  if (!old) return 0;
  // An older snapshot may predate the version that relied on a forgotten
  // source. Suppress the earlier versions of the same topic as well.
  let isolatedFocuses = 0;
  for (const table of Object.keys(revisionTables) as RevisionTable[]) {
    if (version(restored) < revisionTables[table]) continue;
    const remove = restored.prepare(`DELETE FROM ${table} WHERE stream_id=? AND topic=?`);
    const topics = restored.prepare(`SELECT DISTINCT topic FROM ${table} WHERE stream_id=?`).all(id);
    for (const { topic } of topics) {
      if (!policy.has(table, String(topic))) continue;
      remove.run(id, String(topic));
      if (table === "focus_revisions") isolatedFocuses++;
    }
  }
  return isolatedFocuses;
}

export function replay(current: DatabaseSync, restored: DatabaseSync) {
  const insert = restored.prepare("INSERT OR IGNORE INTO exclusions VALUES(?,?,?)");
  for (const row of current.prepare("SELECT route,kind,token FROM exclusions").iterate()) {
    insert.run(row.route!, row.kind!, row.token!);
  }
  omitRevoked(restored);
  const key = (s: Stream) => JSON.stringify([s.source, s.scope]);
  const previous = new Map(streams(restored).map(stream => [key(stream), stream]));
  let isolatedFocuses = 0;
  // Iterate the authority even for streams that did not exist at backup time.
  // A purged stream's numeric SQLite id can subsequently be reused.
  for (const live of streams(current)) {
    const policy = restrictions(restored, live);
    if (policy.has("revoke") || policy.has("purge")) continue;
    const old = previous.get(key(live));
    if (old) {
      if (old.id !== live.id || old.instance !== live.instance) throw new Error(isolation);
      previous.delete(key(live));
      // External links may point to a ref imported only after the snapshot.
      for (const record of restored.prepare(`SELECT ref FROM records WHERE stream_id=?
        UNION SELECT value AS ref FROM records,json_each(related) WHERE stream_id=?`).all(old.id, old.id)) {
        const ref = String(record.ref);
        if (policy.has("ref", ref)) eraseRef(restored, old.id, ref, policy);
      }
    }
    isolatedFocuses += overlay(current, restored, live, old, policy);
  }
  if (previous.size) throw new Error(isolation);
  reseal(restored);
  return isolatedFocuses;
}
