import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { status, withMemory } from "../storage/database.js";
import { pairs } from "./search.js";

const name = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}._:/-]{0,159}$/u);
const route = z.strictObject({ source: name, scope: name });
export type Route = z.infer<typeof route>;
export function destination(source = "local", scope = "main"): Route {
  const result = route.safeParse({ source, scope });
  if (!result.success || sensitive.test(source) || sensitive.test(scope)) throw new Error("请检查来源和范围标识。");
  return result.data;
}

const sensitive = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:Bearer\s+[\w.-]{8,}|gh[pousr]_[\w]{20,}|sk-[\w-]{16,})|(?:密码|password|api[_-]?key|access[_-]?token|cookie|authorization)\s*["']?\s*[:=]\s*\S/i;
const entry = z.strictObject({
  ref: name, kind: name, body: z.string().max(262144), related: z.array(name).max(256).default([]),
}).refine(r => r.kind === "removed" ? !r.body && !r.related.length : !!r.body.trim());
const time = z.iso.datetime({ offset: true }).transform(s => new Date(s).toISOString());
const event = z.strictObject({
  key: name, occurredAt: time, availableAt: time.optional(), entries: z.array(entry).max(1000),
});
const envelope = z.strictObject({
  version: z.literal(1), instance: name, revision: z.int().positive(), events: z.array(event).nonempty(),
});
type Event = z.infer<typeof event>;
const incompatible = "来源、版本或历史不一致，未写入。请核实来源和范围。";

function find(db: DatabaseSync, { source, scope }: Route) {
  const row = db.prepare("SELECT * FROM streams WHERE source=? AND scope=?").get(source, scope);
  if (!row) return null;
  return {
    instance: String(row.instance), revision: Number(row.revision),
    sequence: Number(row.sequence), digest: String(row.digest),
  };
}

export function cursor(home: string, route: Route) {
  if (status(home).schemaVersion === 1) return null;
  return withMemory(home, false, db => find(db, route));
}

function digest(events: Event[]) {
  return createHash("sha256").update(JSON.stringify(events)).digest("hex");
}

function prepare(events: Event[]) {
  if (sensitive.test(JSON.stringify(events))) throw new Error("资料疑似包含凭据，请核实并脱敏。");
  return events.map(e => ({
    ...e, entries: e.entries.map(r => ({ ...r, terms: pairs(r.body).join(" ") })),
  }));
}

function append(db: DatabaseSync, route: Route, instance: string, revision: number,
                fingerprint: string, offset: number, pending: ReturnType<typeof prepare>) {
  const learnedAt = new Date().toISOString();
  const sequence = offset + pending.length;
  const stream = db.prepare(`INSERT INTO streams(source,scope,instance,revision,sequence,digest)
    VALUES(?,?,?,?,?,?) ON CONFLICT(source,scope) DO UPDATE SET
    revision=excluded.revision, sequence=excluded.sequence, digest=excluded.digest RETURNING id`)
    .get(route.source, route.scope, instance, revision, sequence, fingerprint);
  if (!stream) throw new Error(incompatible);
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
      if (item.terms) index.run(row.lastInsertRowid, item.terms);
      addedRecords++;
    }
  }
  return { ...route, revision, sequence, addedEvents: pending.length, addedRecords };
}

export function ingest(home: string, route: Route, input: unknown) {
  if (route.source === "local") throw new Error("local 保留给原生记录，请显式指定外部来源。");
  const parsed = envelope.safeParse(input);
  if (!parsed.success) throw new Error("经历格式不符合版本 1 合同。");
  const { instance, revision, events } = parsed.data;
  if (sensitive.test(instance)) throw new Error("来源实例标识疑似包含凭据。");
  const before = cursor(home, route);
  if (before && (before.instance !== instance || revision < before.revision ||
      events.length < before.sequence || digest(events.slice(0, before.sequence)) !== before.digest)) {
    throw new Error(incompatible);
  }
  if (before?.revision === revision) {
    if (events.length !== before.sequence) throw new Error(incompatible);
    return { ...route, revision, sequence: before.sequence, addedEvents: 0, addedRecords: 0 };
  }
  const fingerprint = digest(events);
  const offset = before?.sequence ?? 0;
  const pending = prepare(events.slice(offset));
  return withMemory(home, true, db => {
    const live = find(db, route);
    if (live?.revision !== before?.revision || live?.digest !== before?.digest) throw new Error(incompatible);
    return append(db, route, instance, revision, fingerprint, offset, pending);
  });
}

export function remember(home: string, scope: string, body: string, ref?: string, links: string[] = []) {
  const route = destination("local", scope);
  const key = randomUUID();
  const parsed = entry.safeParse({ ref: ref ?? key, kind: "experience", body, related: links });
  if (!parsed.success) throw new Error("请检查正文、引用和关联标识。");
  const item = parsed.data;
  const pending = prepare([{ key, occurredAt: new Date().toISOString(), entries: [item] }]);
  return withMemory(home, true, db => {
    const offset = find(db, route)?.sequence ?? 0;
    const exists = db.prepare(`SELECT 1 FROM records r JOIN streams s ON s.id=r.stream_id
      WHERE s.source='local' AND s.scope=? AND r.ref=? LIMIT 1`);
    if (links.some(link => link === item.ref || !exists.get(scope, link))) {
      throw new Error("关联必须指向同一范围中已有的其他记录。");
    }
    const result = append(db, route, "local", offset + 1, "", offset, pending);
    return { ...result, ref: item.ref };
  });
}
