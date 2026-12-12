import { z } from "zod";
import { withMemory } from "../storage/database.js";
import { normalize, pairs } from "./search.js";
import type { Route } from "./sync.js";

const instant = z.iso.datetime({ offset: true });
const maxResults = 20;
const metadata = z.object({
  id: z.number(), ref: z.string(), kind: z.string(), sequence: z.number(),
  related: z.string().transform(s => z.array(z.string()).parse(JSON.parse(s))),
  eventKey: z.string(), occurredAt: z.string(), visibleAt: z.string(), learnedAt: z.string(),
});
type RecordInfo = z.infer<typeof metadata>;
type Reason = "match" | "revision" | "linked";

export function recall(home: string, route: Route, query: string, at?: string, isRef = false) {
  const needle = normalize(query.trim());
  if (!needle || needle.length > 256) throw new Error("检索内容需要 1–256 个字符。");
  if (at !== undefined && (!instant.safeParse(at).success || !Number.isFinite(Date.parse(at)))) {
    throw new Error("--at 需要包含时区的 ISO 8601 时间。");
  }
  const asOf = at === undefined ? null : new Date(at).toISOString();
  return withMemory(home, false, db => {
    const stream = db.prepare("SELECT id FROM streams WHERE source=? AND scope=?").get(route.source, route.scope);
    if (!stream) throw new Error("该来源和范围尚无经历。");
    const streamId = Number(stream.id);
    const rows = db.prepare(`SELECT r.id,r.ref,r.kind,r.sequence,r.related,e.event_key AS eventKey,
        e.occurred_at AS occurredAt,e.visible_at AS visibleAt,e.learned_at AS learnedAt
      FROM records r JOIN events e USING(stream_id,sequence)
      WHERE r.stream_id=? AND (? IS NULL OR e.visible_at<=?) ORDER BY r.sequence DESC,r.id DESC`)
      .all(streamId, asOf, asOf).map(row => metadata.parse(row));
    const latest = new Map<string, RecordInfo>();
    for (const row of rows) if (!latest.has(row.ref)) latest.set(row.ref, row);

    const terms = pairs(needle).slice(0, 16).map(term => `"${term}"`).join(" AND ");
    const candidates = !isRef && terms ? new Set(db.prepare(`SELECT r.id FROM records_fts
      JOIN records r ON r.id=records_fts.rowid JOIN events e USING(stream_id,sequence)
      WHERE records_fts MATCH ? AND r.stream_id=? AND (? IS NULL OR e.visible_at<=?)`)
      .all(terms, streamId, asOf, asOf).map(row => row.id)) : null;
    const body = db.prepare("SELECT body FROM records WHERE stream_id=? AND id=?");
    const read = (row: RecordInfo) => String(body.get(streamId, row.id)?.body);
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
    return { ...route, asOf, truncated, records };
  });
}
