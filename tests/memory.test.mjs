import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const runtime = await startApplication();
after(() => runtime.dispose());
const { recall } = runtime.require("retrieval");
const { cursor, ingest, remember } = runtime.require("memory");
const { initialize, status } = runtime.require("storage");

const time = n => `2026-01-01T00:00:${String(n).padStart(2, "0")}.000Z`;
const route = destination("journal", "garden");
function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "jianzhi-memory-"));
  initialize(dir);
  return dir;
}

function fixture() {
  const events = [];
  function add(ref, body, related = [], kind = "experience") {
    const n = events.length + 1;
    events.push({ key: String(n), occurredAt: time(n), entries: [{ ref, body, kind, related }] });
  }
  add("plan", "旧做法，周五浇水");
  add("why", "保持湿润", ["plan"]);
  add("source", "阅读园艺书", ["why"]);
  return { events, add, batch: () => ({ version: 1, instance: "example", revision: events.length, events }) };
}

test("native records work without any connector; links and edits stay in scope", () => {
  const home = fresh();
  const first = remember(home, "main", "连续中文草稿功能；ＡＢＣ-42");
  remember(home, "main", "随后更正", "change", [first.ref]);
  remember(home, "other", "另一条草稿不可串入", "change");
  assert.throws(() => remember(home, "other", "跨范围", "test", [first.ref]));
  for (const query of ["草稿", "稿", "ABC-42", "连续中文"]) {
    const { records } = recall(home, destination(), query);
    assert.deepEqual(records.map(r => r.reason), ["match", "linked"]);
    assert.doesNotMatch(JSON.stringify(records), /另一条/);
  }
  assert.deepEqual(recall(home, destination(), '" OR *').records, []);
  assert.throws(() => recall(home, route, "草稿"));
  remember(home, "main", "保留修订记录", first.ref);
  const result = recall(home, destination(), "草稿");
  assert.equal(result.records[0].replacedBySequence, 3);
  assert.equal(result.records[1].body, "保留修订记录");
  assert.equal(recall(home, destination(), first.ref, undefined, true).records[0].sequence, 3);
});

test("incremental snapshot is idempotent; source and scope are independent boundaries", () => {
  const home = fresh();
  const f = fixture();
  assert.equal(ingest(home, route, f.batch()).addedEvents, 3);
  assert.equal(ingest(home, route, f.batch()).addedEvents, 0);
  assert.throws(() => ingest(home, destination(), f.batch()));
  const other = fixture();
  other.add("secret", "只有另一来源才知道");
  ingest(home, destination("second", route.scope), other.batch());
  ingest(home, destination(route.source, "other"), other.batch());
  const { records } = recall(home, route, "旧做法");
  assert.deepEqual(records.map(r => r.reason), ["match", "linked", "linked"]);
  assert.equal(records[2].eventKey, "3");
  assert.deepEqual(recall(home, route, "另一来源").records, []);
});

test("revisions, tombstones and time cutoffs do not leak future information", () => {
  const home = fresh();
  const f = fixture();
  ingest(home, route, f.batch());
  f.add("plan", "新做法，改为周三");
  assert.equal(ingest(home, route, f.batch()).addedRecords, 1);
  const old = recall(home, route, "旧做法", "2026-01-01T08:00:02+08:00");
  assert.equal(old.records[0].replacedBySequence, null);
  assert.doesNotMatch(JSON.stringify(old), /新做法|改为周三|园艺书/);
  const now = recall(home, route, "旧做法");
  assert.equal(now.records[0].replacedBySequence, 4);
  assert.equal(now.records[1].reason, "revision");
  assert.match(now.records[1].body, /改为周三/);
  assert.throws(() => recall(home, route, "旧做法", "2026-01-01"));
  f.add("plan", "", [], "removed");
  ingest(home, route, f.batch());
  const removed = recall(home, route, "旧做法");
  assert.equal(removed.records[1].kind, "removed");
  assert.equal(removed.records[0].replacedBySequence, 5);
  assert.deepEqual(recall(home, route, "旧做法", time(2)), old);
});

test("delayed availability also gates events appended in later batches", () => {
  const home = fresh();
  const f = fixture();
  f.events[2].availableAt = time(7);
  ingest(home, route, f.batch());
  f.add("after", "继续阅读");
  ingest(home, route, f.batch());
  assert.deepEqual(recall(home, route, "阅读", time(6)).records, []);
  assert.equal(recall(home, route, "继续阅读", time(7)).records.length, 1);
});

test("conflicts, secrets and failed transaction cannot advance the cursor", () => {
  const home = fresh();
  const f = fixture();
  ingest(home, route, f.batch());
  f.add("one", "第一条");
  f.add("two", "第二条");
  for (const mutate of [
    x => { x.instance = "changed"; },
    x => { x.revision = 2; },
    x => { x.events[0].entries[0].body = "历史被改写"; },
    x => { x.events[3].entries[0].body = "password=synthetic-secret"; },
    x => { x.events[4].key = "4"; },
    x => { x.events[4].entries[0].unknown = "invalid"; },
  ]) {
    const input = structuredClone(f.batch());
    mutate(input);
    assert.throws(() => ingest(home, route, input), e => !e.message.includes("synthetic-secret"));
    assert.equal(cursor(home, route).sequence, 3);
    assert.deepEqual(recall(home, route, "第一条").records, []);
  }
  assert.equal(ingest(home, route, f.batch()).addedRecords, 2);
});

test("exact refs disambiguate prose; capped output never loses a replacement", () => {
  const home = fresh();
  const f = fixture();
  for (let i = 0; i < 21; i++) f.add(`item:${i}`, "正文 item:999", [], "event");
  f.add("item:20", "修正结果");
  ingest(home, route, f.batch());
  assert.deepEqual(recall(home, route, "item:999", undefined, true).records, []);
  const result = recall(home, route, "item:999");
  assert.equal(result.truncated, true);
  assert.equal(result.records.length, 20);
  assert.equal(result.records[1].body, "修正结果");
});

test("empty v1 can migrate; incompatible v2 stays untouched", () => {
  const home = fresh();
  const file = join(home, "jianzhi.db");
  const db = new DatabaseSync(file);
  db.exec(`DROP TABLE records_fts; DROP TABLE records; DROP TABLE events; DROP TABLE streams;
    DELETE FROM schema_migrations WHERE version=3; PRAGMA user_version=1;`);
  db.close();
  const before = status(home);
  assert.throws(() => ingest(home, route, {}));
  assert.equal(status(home).schemaVersion, 1);
  remember(home, "main", "原生记录");
  assert.equal(status(home).schemaVersion, 3);
  assert.equal(status(home).initializedAt, before.initializedAt);
  const old = new DatabaseSync(file);
  old.exec("PRAGMA user_version=2");
  old.close();
  const bytes = readFileSync(file);
  assert.throws(() => initialize(home), /版本 2/);
  assert.throws(() => remember(home, "main", "禁止升级"), /版本 2/);
  assert.deepEqual(readFileSync(file), bytes);
});
