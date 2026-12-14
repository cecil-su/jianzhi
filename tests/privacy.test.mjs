import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { runCli } from "@jianzhi/cli";
import { startApplication } from "../dist/app.js";

const app = await startApplication();
after(() => app.dispose());
const storage = app.require("storage");
const p = storage.privacy;
const { remember, ingest, capture, cursor } = app.require("memory");
const { recall } = app.require("retrieval");
const { resume, contribute } = app.require("continuity");
const route = { source: "local", scope: "garden" };
const offer = basis => ({ version: 1, agent: "demo", session: "one", basis, summary: "派生摘要" });
const scope = ["--source", route.source, "--scope", route.scope];
function fresh() {
  const home = mkdtempSync(join(tmpdir(), "jianzhi-privacy-"));
  storage.initialize(home);
  return home;
}
function db(home, action) {
  const connection = new DatabaseSync(join(home, "jianzhi.db"));
  try { return action(connection); } finally { connection.close(); }
}
async function cli(home, ...args) {
  let output;
  const log = text => { output = text; };
  const exit = await runCli(app, "test", ["--home", home, "--json", ...args], { log, error: log });
  if (!output.startsWith("{")) return { ok: false, exit };
  const response = JSON.parse(output);
  assert.equal(exit, response.ok ? 0 : 1);
  return response;
}

test("pause blocks reads and writes; unpause invalidates outstanding bindings and contributions", async () => {
  const home = fresh();
  const run = (...args) => cli(home, "privacy", ...args);
  assert.equal((await run("pause", "--scope", "garden")).ok, false);
  assert.equal((await run("status", ...scope)).state, "active");
  remember(home, route.scope, "原文", "a");
  remember(home, "other", "独立保留", "a");
  const before = p.bind(home, route);
  const stale = offer(resume(home, route).packet.basis);
  assert.equal((await run("pause", ...scope)).state, "paused");
  for (const f of [() => cursor(home, route), () => remember(home, route.scope, "新记录"),
    () => recall(home, route, "原文"), () => resume(home, route), () => contribute(home, route, stale)]) {
    assert.throws(f, /暂停/);
  }
  assert.equal((await run("unpause", ...scope)).state, "active");
  assert.throws(() => resume(home, before), /失效/);
  assert.throws(() => contribute(home, route, stale), /重新接续/);
  contribute(home, route, offer(resume(home, route).packet.basis));
  const purge = name => run("purge", ...scope, "--confirm", name);
  assert.equal((await purge("garden")).ok, false);
  assert.equal((await run("revoke", ...scope)).state, "revoked");
  assert.throws(() => resume(home, route), /撤权/);
  assert.equal((await run("unpause", ...scope)).ok, false);
  assert.equal((await purge("other")).ok, false);
  const counts = await purge("garden");
  assert.deepEqual([counts.records, counts.handoffs], [1, 1]);
  assert.throws(() => remember(home, route.scope, "不可重新写入"), /撤权/);
  assert.equal(recall(home, { ...route, scope: "other" }, "独立保留").records.length, 1);
  db(home, d => {
    for (const table of ["records", "records_fts", "streams", "events"]) {
      assert.equal(d.prepare("SELECT count(*) AS n FROM " + table).get().n, 1);
    }
  });
});

test("forget removes all revisions, links, FTS and handoffs; old snapshots cannot reactivate them", async () => {
  const home = fresh();
  const file = join(home, "before.db"), target = join(home, "恢复");
  remember(home, route.scope, "待遗忘初版", "a");
  remember(home, route.scope, "待遗忘修订", "a");
  remember(home, route.scope, "保留原文", "keep", ["a"]);
  contribute(home, route, offer(resume(home, route).packet.basis));
  const other = { ...route, scope: "other" };
  remember(home, other.scope, "撤权资料", "a");
  assert.match((await cli(home, "backup", file)).digest, /^[\da-f]{64}$/);
  assert.equal(storage.status(home).schemaVersion, 10);
  assert.equal((await cli(home, "backup", file)).ok, false);
  assert.throws(() => p.backup(home, join(home, "jianzhi.db-wal")), /路径/);
  const original = readFileSync(file);
  const forget = n => cli(home, "privacy", "forget", ...scope, "--ref", "a", "--sequence", n);
  for (const n of ["1", "2e0", "2.0"]) assert.equal((await forget(n)).ok, false);
  assert.deepEqual(await forget("2"), { ok: true, records: 2, handoffs: 1 });
  p.change(home, other, "revoke");
  assert.equal(p.backup(home, join(home, "later.db")).omitted, 1);
  assert.equal((await cli(home, "restore", file, "--to", home)).ok, false);
  assert.deepEqual(await cli(home, "restore", file, "--to", target), { ok: true, restored: true, paused: 1 });
  assert.deepEqual(readFileSync(file), original);
  assert.throws(() => recall(target, route, "保留"), /暂停/);
  p.change(target, route, "unpause");
  for (const dir of [home, target]) {
    assert.throws(() => remember(dir, route.scope, "不可复活", "a"), /排除/);
    assert.throws(() => cursor(dir, other), /撤权/);
    const result = resume(dir, route).packet;
    assert.equal(result.previous, null);
    assert.deepEqual(result.records.map(r => [r.body, r.related]), [["保留原文", []]]);
    assert.equal(recall(dir, route, "待遗忘", "2999-01-01T00:00:00Z").records.length, 0);
    db(dir, d => {
      assert.equal(d.prepare("SELECT count(*) AS n FROM handoffs").get().n, 0);
      assert.equal(d.prepare("SELECT count(*) AS n FROM records_fts WHERE terms MATCH '遗忘'").get().n, 0);
    });
  }
  assert.equal(storage.status(target).model, null);
  assert.throws(() => p.restore(target, file, join(home, "fork")), /隔离/);
});

test("credential-like content is rejected before storage and before model selection", async () => {
  const home = fresh();
  for (const sample of ['{"password":"synthetic-secret"}', "ＡＰＩ＿ＫＥＹ＝synthetic-secret"]) {
    for (const cmd of ["remember", "ask"]) {
      const result = await cli(home, cmd, sample);
      assert.equal(result.ok, false);
      assert.match(result.error, /凭据/);
      assert.doesNotMatch(result.error, /synthetic-secret/);
    }
  }
  assert.equal(cursor(home, { source: "local", scope: "main" }), null);
});

test("full snapshots keep the original prefix but reject new excluded references and links", () => {
  const home = fresh(), external = { source: "journal", scope: "garden" };
  const event = (ref, related = []) => ({ key: "k" + ref, occurredAt: "2025-01-01T00:00:00Z",
    entries: [{ ref, kind: "story", body: "合成记录", related }] });
  const snapshot = events => ({ version: 1, instance: "test", revision: events.length, events });
  ingest(home, external, snapshot([event("one")]));
  p.forget(home, external, "one", 1);
  assert.equal(ingest(home, external, snapshot([event("one")])).addedEvents, 0);
  for (const next of [{ ...event("one"), key: "new" }, event("other", ["one"])]) {
    assert.throws(() => ingest(home, external, snapshot([event("one"), next])), /排除/);
  }
  assert.equal(ingest(home, external, snapshot([event("one"), event("two")])).addedRecords, 1);
  assert.deepEqual(resume(home, external).packet.records.map(r => r.ref), ["two"]);
  p.change(home, external, "revoke");
  assert.throws(() => ingest(home, external, snapshot([event("one"), event("two")])), /撤权/);
});

test("restoring after a context removal drops hidden text; a purged scope stays blocked even after id reuse", () => {
  const home = fresh(), file = join(home, "snapshot"), target = join(home, "other");
  const pi = { source: "pi", scope: "main" };
  const record = (key, body) => capture(home, pi, "pi-live-v1", {
    key, occurredAt: new Date().toISOString(), entries: [{ ref: "a", kind: body ? "interactive" : "removed", body, related: [] }],
  });
  record("first", "隐藏内容");
  remember(home, route.scope, "要清空的范围");
  p.backup(home, file);
  record("edit", "");
  p.change(home, route, "revoke");
  p.purge(home, route, route.scope);
  remember(home, "replacement", "新范围");
  p.restore(home, file, target);
  p.change(target, pi, "unpause");
  assert.deepEqual(recall(target, pi, "隐藏内容").records, []);
  assert.equal(p.status(target, route).state, "purged");
  assert.throws(() => remember(target, route.scope, "禁止新建"), /撤权/);
});

test("corrupt or foreign images, rollback and damaged policy refuse access without activating a copy", () => {
  const home = fresh(), file = join(home, "backup"), target = join(home, "restore");
  remember(home, route.scope, "保留原文", "a");
  db(home, d => d.exec("CREATE TRIGGER deny BEFORE DELETE ON records BEGIN SELECT RAISE(ABORT,'denied'); END;"));
  assert.throws(() => p.forget(home, route, "a", 1), /denied/);
  assert.equal(storage.status(home).schemaVersion, 3);
  assert.equal(recall(home, route, "保留").records.length, 1);
  db(home, d => d.exec("DROP TRIGGER deny"));
  p.backup(home, file);
  assert.throws(() => p.restore(fresh(), file, target), /隔离/);
  const invalid = join(home, "invalid");
  writeFileSync(invalid, Buffer.concat([readFileSync(file), Buffer.from([1])]));
  assert.throws(() => p.restore(home, invalid, target), /隔离/);
  assert.equal(existsSync(target), false);
  const copy = fresh();
  copyFileSync(file, join(copy, "jianzhi.db"));
  assert.throws(() => storage.status(copy), /隔离/);
  p.forget(home, route, "a", 1);
  db(home, d => d.exec("DELETE FROM exclusions"));
  assert.throws(() => cursor(home, route), /隔离/);
  assert.throws(() => p.restore(home, file, target), /隔离/);
  assert.equal(existsSync(target), false);
});
