import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { normalize, type FocusRevision, type Revision, type ThinkRun } from "@jianzhi/protocol";
import type { RevisionTable } from "./schema.js";

type Exclude = (table: RevisionTable, topic: string, origin?: string) => void;

// Follow dependencies between whole topics. A replacement may have changed
// evidence, so deleting only matching rows would promote a superseded version.
function cascade(affected: Set<string>, edges: [string, string][]) {
  const children = new Map<string, Set<string>>();
  for (const [parent, child] of edges) {
    if (!children.has(parent)) children.set(parent, new Set());
    children.get(parent)!.add(child);
  }
  // Iteration over a Set visits new additions once, even for cyclic histories.
  for (const id of affected) {
    for (const child of children.get(id) ?? []) affected.add(child);
  }
}

// The caller owns the transaction and must run this before deleting records.
// Notify it once per topic, so a backup predating the dependent version cannot
// restore an older version that no longer has a visible link to the exclusion.
export function pruneDerived(db: DatabaseSync, streamId: number, ref: string, exclude?: Exclude) {
  function history<T>(table: RevisionTable) {
    return db.prepare(`SELECT topic,version,content FROM ${table} WHERE stream_id=?`).all(streamId)
      .map(row => ({ topic: String(row.topic), version: Number(row.version), data: JSON.parse(String(row.content)) as T }));
  }
  function remove(table: RevisionTable, topics: Set<string>, origins?: Map<string, string>) {
    const del = db.prepare(`DELETE FROM ${table} WHERE stream_id=? AND topic=?`);
    let count = 0;
    for (const topic of topics) {
      exclude?.(table, topic, origins?.get(topic));
      count += Number(del.run(streamId, topic).changes);
    }
    return count;
  }

  const mind = new Set<string>();
  const parents: [string, string][] = [];
  for (const { topic, data } of history<Revision>("mind_revisions")) {
    if (data.evidence.ref === ref) mind.add(topic);
    if (data.basedOn) parents.push([data.basedOn.id, topic]);
  }
  cascade(mind, parents);

  const focus = new Set<string>();
  const origins = new Map<string, string>();
  const revisions = history<FocusRevision>("focus_revisions");
  for (const { topic, data } of revisions) {
    origins.set(topic, data.origin.ref);
    if ([data.origin, data.activation, data.progress, data.resolution].some(c => c?.ref === ref)) focus.add(topic);
  }

  // An inbox notice may have used this record without ever citing it as
  // progress. Scrub only matching link fingerprints under the linked origins,
  // preserving separate decisions such as pause, mute and revoke.
  const notices = new Map<string, Set<string>>();
  for (const row of db.prepare("SELECT body,related FROM records WHERE stream_id=? AND ref=?").all(streamId, ref)) {
    const text = normalize(String(row.body)).trim().replace(/\s+/gu, " ");
    const key = "link:" + createHash("sha256").update(text).digest("hex");
    for (const origin of JSON.parse(String(row.related)) as string[]) {
      if (!notices.has(origin)) notices.set(origin, new Set());
      notices.get(origin)!.add(key);
    }
  }
  const update = db.prepare("UPDATE focus_revisions SET content=? WHERE stream_id=? AND topic=? AND version=?");
  for (const { topic, version, data } of revisions) {
    const keys = notices.get(data.origin.ref);
    if (focus.has(topic) || !keys || !data.announced) continue;
    const keep = data.announced.filter(k => !keys.has(k));
    if (keep.length !== data.announced.length) {
      update.run(JSON.stringify({ ...data, announced: keep }), streamId, topic, version);
    }
  }

  const thinking = new Set<string>();
  const subjects = new Map<string, string>();
  const links: [string, string][] = [];
  for (const { topic, data } of history<ThinkRun>("think_runs")) {
    if ((data.focusId && focus.has(data.focusId)) || data.origin.ref === ref ||
        data.evidence.some(c => c.ref === ref)) thinking.add(topic);
    if (data.delta) links.push([data.delta.previousId, topic]);
    // A later run can change which evidence it cites. Keep the same subject
    // boundary as the planner, including independent focuses sharing an origin.
    const key = JSON.stringify([data.focusId, data.origin.ref]);
    const first = subjects.get(key);
    if (!first) subjects.set(key, topic);
    else if (first !== topic) links.push([first, topic], [topic, first]);
  }
  cascade(thinking, links);

  return {
    mind: remove("mind_revisions", mind),
    focus: remove("focus_revisions", focus, origins),
    thinking: remove("think_runs", thinking),
  };
}
