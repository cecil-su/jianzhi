import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const app = await startApplication();
after(() => app.dispose());
const storage = app.require("storage");
const { backup, restore, revoke, purge, forget } = storage.privacy;
const { remember, ingest } = app.require("memory");
const { recall } = app.require("retrieval");
const mind = app.require("mind");
const focus = app.require("focus");
const thinking = app.require("thinking");
const route = destination();
const policy = { signal: app.signal, permits: () => true };
const budget = { calls: 1, bytes: 8192, timeoutMs: 5000 };
const think = (home, id, scope = "main") => thinking.offline(home, { id, scope, budget, model: "offline" }, policy);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "jianzhi-snapshot-"));
  const home = join(root, "current");
  storage.initialize(home);
  return { root, home, file: join(root, "before.jz"), target: join(root, "restored") };
}
function database(file, action) {
  const db = new DatabaseSync(file);
  try { return action(db); } finally { db.close(); }
}
function question(home, scope = "main") {
  remember(home, scope, "批量处理能缩短等待吗？", "q");
  remember(home, scope, "逐条处理：等待 12 分钟", "a", ["q"]);
  remember(home, scope, "批量处理：等待 6 分钟", "b", ["q"]);
}
function study(home, scope = "main") {
  return focus.change(home, scope, "study", 0, { action: "add",
    spec: { kind: "question" }, origin: { ref: "q", sequence: 1 } });
}

test("an unregistered, altered, foreign or unverifiable image stays isolated", () => {
  const { home, file, target, root } = fixture();
  const { home: other } = fixture();
  remember(home, "main", "快照敏感样本", "sample");
  const { digest } = backup(home, file);
  const bytes = readFileSync(file);
  assert.equal(digest, createHash("sha256").update(bytes).digest("hex"));
  backup(other, join(root, "other.jz"));
  const invalid = join(root, "invalid");
  writeFileSync(invalid, Buffer.concat([bytes, Buffer.from("tamper")]));
  for (const [master, image] of [[other, file], [home, invalid], [home, join(home, "jianzhi.db")]]) {
    assert.throws(() => restore(master, image, target), /隔离/);
    assert.equal(existsSync(target), false);
  }
  const bypass = join(root, "untrusted");
  mkdirSync(bypass);
  copyFileSync(file, join(bypass, "jianzhi.db"));
  copyFileSync(join(home, "config.json"), join(bypass, "config.json"));
  assert.throws(() => storage.initialize(bypass), /隔离/);
  assert.throws(() => recall(bypass, route, "样本"), /隔离/);
  const path = join(home, "jianzhi.db");
  renameSync(path, path + ".unavailable");
  assert.throws(() => restore(home, file, target), /隔离/);
  assert.equal(existsSync(target), false);
  assert.deepEqual(readFileSync(file), bytes);
});

test("failed backup never migrates, overwrites or registers a partial file", () => {
  const { root, home, file } = fixture();
  remember(home, "main", "合成记录", "q");
  writeFileSync(file, "original");
  assert.throws(() => backup(home, file));
  assert.equal(readFileSync(file, "utf8"), "original");
  assert.throws(() => backup(home, join(root, "missing", "bad")));
  assert.throws(() => revoke(home, {}), /明确/);
  assert.throws(() => revoke(home, { scope: "main" }), /明确/);
  assert.equal(storage.status(home).schemaVersion, 3);
  assert.equal(recall(home, route, "合成").records.length, 1);
});

test("restore validates WAL snapshots, drops revoked streams and never restores settings or plugin grants", () => {
  const { root, home, file, target } = fixture();
  const path = join(home, "jianzhi.db");
  const restricted = destination("local", "restricted");
  const gone = destination("local", "gone");
  writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, model: { provider: "mock", id: "old" } }));
  mkdirSync(join(home, "plugins"));
  writeFileSync(join(home, "plugins", "registration.json"), "fixture");
  database(path, db => {
    db.exec("PRAGMA journal_mode=WAL");
    remember(home, "main", "保留本条", "ok");
    remember(home, "restricted", "已撤权范围", "x");
    remember(home, "gone", "已清除范围", "x");
    backup(home, file);
    revoke(home, restricted);
    revoke(home, gone);
    purge(home, gone);
    remember(home, "new", "复用流号", "x");
    const after = join(root, "after.jz");
    backup(home, after);
    database(after, copy => {
      assert.equal(copy.prepare("SELECT count(*) AS n FROM records WHERE ref='x'").get().n, 1);
      assert.deepEqual(copy.prepare("SELECT rowid FROM records_fts WHERE records_fts MATCH '撤权'").all(), []);
    });
    restore(home, file, target);
  });
  assert.equal(storage.status(target, { check: true }).model, null);
  assert.equal(existsSync(join(target, "plugins")), false);
  assert.equal(recall(target, route, "保留").records.length, 1);
  for (const stream of [restricted, gone]) {
    assert.throws(() => recall(target, stream, "范围"), /撤权/);
    assert.throws(() => remember(target, stream.scope, "新输入"), /撤权/);
  }
  assert.throws(() => restore(target, file, join(root, "fork")), /隔离/);
  assert.equal(storage.status(home).model.id, "old");
});

test("forgetting a later revision also excludes the earlier, differently grounded Mind topic", () => {
  const { home, file, target } = fixture();
  remember(home, "main", "曾经的安排", "prior");
  mind.confirm(home, "main", "decision", 0, { ref: "prior", text: "曾经的安排", sequence: 1 });
  backup(home, file);
  remember(home, "main", "新的安排", "private");
  mind.confirm(home, "main", "decision", 1, { ref: "private", text: "新的安排", sequence: 2 });
  assert.equal(forget(home, route, "private", 2).mind, 2);
  restore(home, file, target);
  assert.deepEqual(mind.history(target, route), []);
  assert.equal(recall(target, route, "曾经").records.length, 1);
  assert.throws(() => remember(target, "main", "不能重建", "private"), /遗忘/);
});

test("restore respects post-snapshot issues, revocations and run identities even for entirely new streams", async () => {
  const { home, file, target } = fixture();
  backup(home, file);
  question(home);
  study(home);
  focus.revoke(home, "main", "study", 1);
  question(home, "separate");
  await think(home, "already", "separate");
  restore(home, file, target);
  question(target);
  assert.equal(await think(target, "next"), null);
  assert.throws(() => study(target), /停用/);
  question(target, "separate");
  assert.equal(await think(target, "again", "separate"), null);
  remember(target, "separate", "批量处理：等待 15 分钟", "c", ["q"]);
  await assert.rejects(think(target, "already", "separate"), /停用/);
  assert.equal((await think(target, "fresh", "separate")).status, "completed");
});

test("control-only changes keep the commitment, and a revoked focus with its old report stays unavailable", async () => {
  const { home, file, target } = fixture();
  question(home);
  study(home);
  await think(home, "first");
  remember(home, "main", "试验后恢复", "trial");
  focus.change(home, "main", "pending", 0, { action: "add",
    spec: { kind: "commitment", owner: "试验者", closeWhen: "回执" }, origin: { ref: "trial", sequence: 4 } });
  remember(home, "main", "试验结束", "event", ["trial"]);
  backup(home, file);
  focus.revoke(home, "main", "study", 1);
  assert.equal(focus.inbox(home, "main").length, 1);
  focus.change(home, "main", "pending", 2, { action: "pause" });
  focus.change(home, "main", "pending", 3, { action: "mute" });
  assert.equal(restore(home, file, target).isolatedFocuses, 1);
  assert.deepEqual(focus.show(target, "main").map(f => [f.id, f.muted, f.paused]), [["pending", true, true]]);
  assert.deepEqual(focus.inbox(target, "main"), []);
  assert.deepEqual(thinking.history(target, "main"), []);
  assert.equal(await think(target, "later"), null);
});

test("an unknown call cannot be sent again after restore or erasure of later evidence", async () => {
  const { home, file, target } = fixture();
  question(home);
  backup(home, file);
  const response = Promise.withResolvers();
  const pending = thinking.run(home, { scope: "main", id: "sent", model: "mock", budget },
    { model: "mock", investigate: () => response.promise }, policy);
  restore(home, file, target);
  assert.equal(await think(target, "restored"), null);
  remember(home, "main", "批量处理：等待 15 分钟", "c", ["q"]);
  await think(home, "second");
  forget(home, route, "c", 4);
  assert.equal(await think(home, "third"), null);
  response.resolve(null);
  await assert.rejects(pending);
});

test("a forward link in an old external snapshot cannot reveal a later exclusion", () => {
  const { home, file, target } = fixture();
  const feed = destination("feed", "garden");
  const event = (ref, related) => ({ key: ref, occurredAt: "2026-01-01T00:00:00Z",
    entries: [{ ref, related, body: "测试", kind: "experience" }] });
  const events = [event("old", ["later"])];
  const send = to => ingest(to, feed, { version: 1, instance: "test", revision: events.length, events });
  send(home);
  backup(home, file);
  events.push(event("later", []));
  send(home);
  forget(home, feed, "later", 2);
  restore(home, file, target);
  assert.deepEqual(recall(target, feed, "old", undefined, true).records[0].related, []);
  assert.equal(send(target).addedRecords, 0);
});

test("a backup of a v6 library cannot restore a forgotten observation, its FTS terms, focus, reasoning or claims", async () => {
  const { home, file, target, root } = fixture();
  question(home);
  study(home);
  const text = "珍稀样本，更正前提";
  remember(home, "main", text, "marked", ["q"]);
  mind.confirm(home, "main", "conclusion", 0, { text, ref: "marked", sequence: 4 });
  focus.change(home, "main", "study", 1, { action: "progress", evidence: { ref: "marked", sequence: 4 }, quote: text });
  assert.equal((await think(home, "first")).status, "completed");
  assert.equal(storage.status(home).schemaVersion, 6);
  backup(home, file);
  assert.equal(storage.status(home).schemaVersion, 7);
  assert.deepEqual(forget(home, route, "marked", 4), { records: 1, mind: 1, focus: 2, thinking: 2 });
  restore(home, file, target);
  const second = join(root, "second.jz");
  const final = join(root, "second-copy");
  backup(target, second);
  restore(target, second, final);
  for (const copy of [home, target, final]) {
    assert.deepEqual(recall(copy, route, "珍稀").records, []);
    assert.equal(recall(copy, route, "逐条").records[0].ref, "a");
    assert.deepEqual(mind.history(copy, route), []);
    assert.deepEqual(focus.show(copy, "main"), []);
    assert.deepEqual(thinking.history(copy, "main"), []);
    assert.equal(await think(copy, "again"), null);
    assert.throws(() => remember(copy, "main", "重新写入", "marked"), /遗忘/);
    database(join(copy, "jianzhi.db"), db => {
      assert.deepEqual(db.prepare("SELECT rowid FROM records_fts WHERE records_fts MATCH '珍稀'").all(), []);
      for (const table of ["mind_revisions", "focus_revisions", "think_runs"]) {
        assert.deepEqual(db.prepare(`SELECT * FROM ${table}`).all(), []);
      }
    });
  }
});

test("after a stream purge, an old backup cannot reintroduce data through a reused numeric id", () => {
  const { home, target, file } = fixture();
  remember(home, "main", "即将退出", "x");
  backup(home, file);
  revoke(home, route);
  purge(home, route);
  remember(home, "other", "新的独立范围", "x");
  restore(home, file, target);
  assert.throws(() => remember(target, "main", "不可复活", "x"), /撤权/);
  assert.equal(remember(target, "other", "新建同名引用", "x").sequence, 1);
  assert.equal(recall(target, destination("local", "other"), "即将退出").records.length, 0);
});
