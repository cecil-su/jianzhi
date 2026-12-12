import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const app = await startApplication();
after(() => app.dispose());
const storage = app.require("storage");
const { revoke, purge, forget } = storage.privacy;
const { remember, ingest, cursor } = app.require("memory");
const { recall } = app.require("retrieval");
const route = destination();
function fixture() {
  const home = mkdtempSync(join(tmpdir(), "jianzhi-exit-"));
  storage.initialize(home);
  return home;
}

function database(home, action) {
  const db = new DatabaseSync(join(home, "jianzhi.db"));
  try { return action(db); } finally { db.close(); }
}

test("revoke stops every consumer before access, purge removes the stream but leaves the block", async () => {
  const home = fixture();
  remember(home, "main", "被撤权资料", "q");
  remember(home, "other", "独立资料", "q");
  const mind = app.require("mind");
  const focus = app.require("focus");
  const thinking = app.require("thinking");
  const { evidence } = mind.confirm(home, "main", "idea", 0, { ref: "q", text: "被撤权资料", sequence: 1 });
  focus.change(home, "main", "item", 0, { action: "add", spec: { kind: "question" }, origin: { ref: "q", sequence: 1 } });
  assert.throws(() => purge(home, route), /先撤权/);
  assert.equal(storage.status(home).schemaVersion, 5);
  const policy = { signal: app.signal, permits: () => true };
  const request = { model: "test", id: "test", domain: "personal", expected: 0, evidence };
  const provider = { model: "test", async propose() { revoke(home, route); return { text: "不应保留" }; } };
  await assert.rejects(mind.extract(home, route, request, provider, policy), /撤权/);
  assert.deepEqual(revoke(home, route), { revoked: true });
  assert.equal(storage.status(home).schemaVersion, 7);
  const never = () => assert.fail("revoked stream reached a callback");
  for (const read of [
    () => cursor(home, route), () => remember(home, "main", "新建"),
    () => recall(home, route, "资料", "2030-01-01T00:00:00Z"),
    () => storage.read(home, route, null, never), () => storage.append(home, route, never),
    () => storage.journal(home, route, "read", never), () => storage.focusLog(home, route, "write", never),
    () => storage.research(home, route, "read", never), () => mind.personal(home, route),
    () => focus.show(home, "main"), () => thinking.history(home, "main"),
  ]) assert.throws(read, /撤权/);
  await assert.rejects(thinking.run(home, { id: "run", model: "test", scope: "main",
    budget: { calls: 1, bytes: 8192, timeoutMs: 500 } }, { model: "test", investigate: never }, policy), /撤权/);
  database(home, db => assert.equal(db.prepare("SELECT count(*) AS n FROM records").get().n, 2));
  assert.deepEqual(purge(home, route), { records: 1, mind: 1, focus: 1, thinking: 0 });
  assert.throws(() => remember(home, "main", "重新写入", "q"), /撤权/);
  assert.equal(recall(home, destination("local", "other"), "独立").records[0].ref, "q");
  database(home, db => {
    for (const table of ["events", "records", "streams", "records_fts"]) {
      assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 1);
    }
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  });
});

test("old imports verify their prefix, new revisions and links cannot reintroduce an excluded reference", () => {
  const home = fixture();
  const stream = destination("feed", "garden");
  const item = (ref, body, related = []) => ({ ref, body, related, kind: "experience" });
  const events = [];
  function append(...entries) {
    events.push({ key: "k" + events.length, occurredAt: "2026-01-01T00:00:00Z", entries });
    return { version: 1, instance: "test", revision: events.length, events };
  }
  const first = append(item("x", "孤鹭首版"), item("y", "留存", ["x", "z"]));
  ingest(home, stream, first);
  const update = append(item("x", "孤鹭修订"));
  ingest(home, stream, update);
  const before = cursor(home, stream);
  assert.throws(() => forget(home, stream, "x", 1), /序号/);
  assert.equal(storage.status(home).schemaVersion, 3);
  assert.equal(forget(home, stream, "x", 2).records, 2);
  assert.deepEqual(cursor(home, stream), before);
  assert.equal(ingest(home, stream, update).addedEvents, 0);
  const third = append(item("x", "孤鹭重现"), item("z", "新项目", ["x", "y"]));
  const receipt = ingest(home, stream, third);
  assert.equal(receipt.addedRecords, 1);
  assert.equal(receipt.sequence, 3);
  assert.deepEqual(recall(home, stream, "孤鹭").records, []);
  assert.deepEqual(recall(home, stream, "留存").records.map(r => r.related), [["z"], ["y"]]);
  assert.equal(ingest(home, stream, append(item("x", "孤鹭再现"))).addedRecords, 0);
  assert.equal(cursor(home, stream).sequence, 4);
  database(home, db => {
    assert.deepEqual(db.prepare("SELECT rowid FROM records_fts WHERE records_fts MATCH '孤鹭'").all(), []);
    assert.deepEqual(db.prepare("SELECT rowid FROM records_fts WHERE terms LIKE '%孤鹭%'").all(), []);
    assert.deepEqual(db.prepare("SELECT id FROM records WHERE ref='x'").all(), []);
    assert.equal(db.prepare("SELECT count(*) AS n FROM records_fts").get().n, 2);
  });
  revoke(home, stream);
  assert.throws(() => ingest(home, stream, append(item("n", "新条目"))), /撤权/);
});

test("any failure rolls back the migration, original, FTS and exclusions together", () => {
  const home = fixture();
  remember(home, "main", "故障回滚", "x");
  database(home, db => db.exec(`CREATE TRIGGER fail_forget BEFORE DELETE ON records
    BEGIN SELECT RAISE(ABORT,'synthetic failure'); END`));
  assert.throws(() => forget(home, route, "x", 1), /synthetic failure/);
  assert.equal(storage.status(home, { check: true }).schemaVersion, 3);
  assert.equal(recall(home, route, "故障").records.length, 1);
  database(home, db => db.exec("DROP TRIGGER fail_forget"));
  assert.equal(remember(home, "main", "仍可写入", "x").sequence, 2);
  assert.equal(forget(home, route, "x", 2).records, 2);
  assert.equal(storage.status(home).schemaVersion, 7);
  database(home, db => db.exec("DELETE FROM exclusions"));
  const path = join(home, "jianzhi.db");
  const bytes = readFileSync(path);
  assert.throws(() => storage.status(home), /隔离/);
  assert.throws(() => remember(home, "main", "不能写入", "x"), /隔离/);
  assert.deepEqual(readFileSync(path), bytes);
});
