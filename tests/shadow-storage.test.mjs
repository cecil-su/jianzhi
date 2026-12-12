import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const app = await startApplication();
after(() => app.dispose());
const storage = app.require("storage");
const { backup, restore, revoke, forget, purge } = storage.privacy;
const { remember } = app.require("memory");
const main = destination();
const other = destination("local", "other");
const digest = text => createHash("sha256").update(text).digest("hex");
const read = (home, route = main) => storage.shadow(home, route, "read", v => v.history);
const write = (home, action, route = main) => storage.shadow(home, route, "write", action);
function prediction(v, id) {
  return {
    id, version: 1, savedAt: v.now, queryHash: digest("query-" + id), turnHash: digest("turn-" + id),
    cutoff: v.position.sequence, algorithm: "literal-confirmed-v1", split: "regression", seal: digest("seal-" + id),
    baseline: null, candidate: null, dependencies: [], nonce: digest("salt-" + id),
  };
}
const append = (home, id, overrides, route) => write(home, v => {
  const row = { ...prediction(v, id), ...overrides };
  v.append(row);
  return row;
}, route);
const score = (home, row, outcome = "silent") => write(home, v => {
  const scored = { ...row, version: 2, savedAt: v.now, outcome };
  v.append(scored);
  return scored;
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "jianzhi-shadow-storage-"));
  const home = join(root, "live");
  storage.initialize(home);
  remember(home, "main", "合成样本", "item");
  return { root, home, file: join(root, "before.jz"), target: join(root, "copy") };
}
function assertExcluded(home, row, route = main) {
  storage.shadow(home, route, "read", v => {
    assert.equal(v.excluded("id", row.id), true);
    assert.equal(v.excluded("query", row.queryHash), true);
    assert.equal(v.excluded("turn", row.turnHash), true);
    assert.equal(v.history.some(s => s.id === row.id), false);
  });
}

for (const from of [3, 4, 5, 6, 7]) {
  test(`first committed shadow entry upgrades v${from} through the privacy schema`, async () => {
    const { home, file } = fixture();
    if (from >= 4) app.require("mind").confirm(home, "main", "one", 0,
      { ref: "item", sequence: 1, text: "合成样本" });
    if (from >= 5) app.require("focus").change(home, "main", "question", 0,
      { action: "add", spec: { kind: "question" }, origin: { ref: "item", sequence: 1 } });
    if (from >= 6) {
      remember(home, "main", "新线索", "second", ["item"]);
      await app.require("thinking").offline(home, { id: "first", model: "offline", scope: "main",
        budget: { calls: 1, bytes: 8192, timeoutMs: 5000 } }, { signal: app.signal, permits: () => true });
    }
    if (from >= 7) backup(home, file);
    const cursor = storage.cursor(home, main);
    const before = app.require("mind").history(home, main);
    assert.deepEqual(read(home), []);
    assert.throws(() => write(home, async v => v.append(prediction(v, "aborted"))), /同步/);
    assert.equal(storage.status(home).schemaVersion, from);
    const first = append(home, "one");
    assert.equal(storage.status(home).schemaVersion, 8);
    assert.deepEqual(read(home), [first]);
    storage.shadow(home, main, "read", v => {
      assert.deepEqual(v.mind, before);
      assert.deepEqual(v.position, cursor);
      assert.throws(() => v.retire(first.id), /只读/);
      assert.throws(() => v.append({ ...first, id: "new", savedAt: v.now }), /只读/);
    });
  });
}

test("a score must refer to an earlier transaction and retain its full prediction", () => {
  const { home } = fixture();
  const row = append(home, "first");
  assert.throws(() => write(home, v => {
    const next = prediction(v, "next");
    v.append(next);
    v.append({ ...next, version: 2, outcome: "unknown" });
  }), /封存/);
  for (const patch of [{ split: "independent" }, { cutoff: 0 }, { seal: "changed" }, { nonce: "new" },
    { queryHash: digest("new") }, { baseline: { bytes: 0 } }]) {
    assert.throws(() => score(home, { ...row, ...patch }), /预测/);
  }
  assert.deepEqual(read(home), [row]);
  const scored = score(home, row);
  assert.throws(() => score(home, row), /评分/);
  assert.deepEqual(read(home), [row, scored]);
});

test("manual retirement is atomic, stays in scope and blocks all three identities", () => {
  const { home, file, target } = fixture();
  remember(home, "other", "独立样本", "item");
  const row = append(home, "one");
  const independent = append(home, "one", {}, other);
  score(home, row);
  backup(home, file);
  assert.throws(() => write(home, v => { v.retire("one"); throw new Error("aborted"); }), /aborted/);
  assert.equal(read(home).length, 2);
  write(home, v => v.retire("one"));
  restore(home, file, target);
  for (const copy of [home, target]) {
    assertExcluded(copy, row);
    assert.deepEqual(read(copy, other), [independent]);
    for (const key of ["id", "turnHash", "queryHash"]) {
      assert.throws(() => append(copy, "next", { [key]: row[key] }), /排除/);
    }
  }
});

test("forget covers either selection, later Mind evidence and the scored outcome", () => {
  const { home, file, target } = fixture();
  const mind = app.require("mind");
  const { evidence } = mind.confirm(home, "main", "old", 0, { ref: "item", text: "合成样本", sequence: 1 });
  remember(home, "main", "更正内容", "later");
  const second = storage.shadow(home, main, "read", view => {
    const { ref, sequence, eventKey } = view.rows[0];
    return { ...main, instance: view.instance, ref, sequence, eventKey };
  });
  const samples = [
    append(home, "left", { baseline: { evidence: second, bytes: 12 } }),
    append(home, "right", { candidate: { evidence: second, bytes: 12 } }),
    append(home, "prior", { candidate: { evidence, mindId: "old", mindVersion: 1, bytes: 12 } }),
    append(home, "outcome"),
  ];
  score(home, samples.at(-1), second);
  const keep = append(home, "unrelated", { baseline: { evidence, bytes: 12 } });
  backup(home, file);
  mind.confirm(home, "main", "old", 1, { ref: "later", text: "更正内容", sequence: 2 });
  assert.equal(forget(home, main, "later", 2).shadow, 4);
  restore(home, file, target);
  for (const copy of [home, target]) {
    for (const sample of samples) assertExcluded(copy, sample);
    assert.deepEqual(read(copy), [keep]);
  }
});

test("restoring v7 suppresses later samples even from a stream created after backup", () => {
  const { home, file, target } = fixture();
  backup(home, file);
  const row = append(home, "new");
  remember(home, "other", "新范围", "x");
  const second = append(home, "other", {}, other);
  restore(home, file, target);
  assert.equal(storage.status(target).schemaVersion, 7);
  assertExcluded(target, row);
  remember(target, "other", "重建", "x");
  assertExcluded(target, second, other);
  append(target, "fresh");
  assert.equal(storage.status(target).schemaVersion, 8);
  assertExcluded(target, row);
});

test("restore never reopens a graded sample and retains unaffected predictions and scores", () => {
  const { home, file, target } = fixture();
  const pending = append(home, "pending");
  const old = append(home, "done");
  const graded = score(home, old);
  const changed = append(home, "changed");
  backup(home, file);
  score(home, changed, "unknown");
  const later = append(home, "later");
  restore(home, file, target);
  assert.deepEqual(read(target), [pending, old, graded]);
  assertExcluded(target, changed);
  assertExcluded(target, later);
  score(target, pending, "unknown");
  assert.throws(() => score(target, old), /评分/);
});

test("revoke and purge include shadow samples and v8 still verifies its policy seal", () => {
  const { home, file, target } = fixture();
  const row = append(home, "one");
  score(home, row);
  revoke(home, main);
  assert.throws(() => read(home), /撤权/);
  assert.throws(() => append(home, "next"), /撤权/);
  backup(home, file);
  assert.equal(purge(home, main).shadow, 1);
  restore(home, file, target);
  assert.throws(() => read(target), /撤权/);
  const db = new DatabaseSync(join(home, "jianzhi.db"));
  try {
    assert.deepEqual(db.prepare("SELECT * FROM shadow_revisions").all(), []);
    db.exec("DELETE FROM exclusions");
  } finally { db.close(); }
  assert.throws(() => storage.status(home), /隔离/);
});

test("shadow access rejects clock rollback past the event head or a saved prediction", t => {
  const now = Date.parse("2026-10-01T00:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const { home } = fixture();
  t.mock.timers.tick(1000);
  append(home, "first");
  t.mock.timers.setTime(now);
  assert.throws(() => read(home), /时钟/);
  t.mock.timers.tick(2000);
  remember(home, "main", "最新事件", "last");
  forget(home, main, "last", 2);
  t.mock.timers.setTime(now + 1000);
  assert.throws(() => append(home, "second"), /时钟/);
  t.mock.timers.tick(2000);
  assert.equal(read(home).length, 1);
});
