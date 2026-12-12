import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const promise = { kind: "commitment", owner: "试验负责人", condition: "确已开启", closeWhen: "核对恢复回执" };
async function fixture(t) {
  const runtime = await startApplication();
  t.after(() => runtime.dispose());
  const home = mkdtempSync(join(tmpdir(), "jianzhi-focus-"));
  const storage = runtime.require("storage");
  const memory = runtime.require("memory");
  const focus = runtime.require("focus");
  storage.initialize(home);
  function note(ref, text, links = ["trial"], scope = "main") {
    const { sequence } = memory.remember(home, scope, text, ref, links);
    return { ref, sequence };
  }
  const origin = note("trial", "只在本轮试验临时开启，结束后恢复", []);
  const change = (id, expected, action, args = {}) => focus.change(home, "main", id, expected, { action, ...args });
  const add = (id = "trial", spec = promise) => change(id, 0, "add", { origin, spec });
  const show = (id = "trial") => focus.show(home, "main", id)[0];
  return { runtime, home, storage, focus, change, show, add, note, origin };
}

test("independent kinds, no implicit promotion, expiry or closure by omission", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T00:00:00Z") });
  const { add, show, focus, change, home, note } = await fixture(t);
  for (const kind of ["prediction", "opportunity", "question"]) add(kind, { kind });
  assert.equal(show("prediction").state, "candidate");
  assert.throws(() => change("prediction", 1, "add", { spec: promise, origin: { ref: "trial", sequence: 1 } }));
  assert.throws(() => add("fake", { kind: "prediction", owner: "他人" }));
  assert.throws(() => add("incomplete", { kind: "commitment" }));
  assert.equal(add().state, "observing");
  assert.equal(change("opportunity", 1, "pause").state, "dormant");
  assert.throws(() => change("opportunity", 1, "resume"), /版本冲突/);
  assert.equal(change("opportunity", 2, "resume").state, "observing");
  assert.equal(change("question", 1, "dismiss").state, "dismissed");
  assert.throws(() => change("trial", 1, "dismiss"), /关闭依据/);
  t.mock.timers.tick(365 * 86400000);
  note("summary", "试验总结", []);
  assert.equal(show().state, "observing");
  assert.equal(focus.show(home, "main").length, 4);
});

test("v3 and v4 upgrade lazily; failed writes roll back; unknown schema is never adopted", async t => {
  const { home, storage, add, runtime, origin, focus } = await fixture(t);
  const route = destination();
  assert.deepEqual(focus.show(home, "main"), []);
  assert.throws(() => storage.focusLog(home, route, "write", view => {
    view.append({ id: "a", version: 1, savedAt: view.now });
    throw new Error("rollback");
  }), /rollback/);
  assert.equal(storage.status(home).schemaVersion, 3);
  const mind = runtime.require("mind");
  mind.confirm(home, "main", "pref", 0, { ...origin, text: "只在本轮试验临时开启，结束后恢复" });
  assert.equal(storage.status(home).schemaVersion, 4);
  add();
  assert.equal(storage.status(home, { check: true }).schemaVersion, 5);
  assert.equal(mind.personal(home, route)[0].id, "pref");
  const file = join(home, "jianzhi.db");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA user_version=90");
  db.close();
  const before = readFileSync(file);
  assert.throws(() => add("another"));
  assert.deepEqual(readFileSync(file), before);
});

test("origin is a specific local revision; stale or untrusted fields cannot create a focus", async t => {
  const { focus, home, change, add, note, show, origin } = await fixture(t);
  assert.throws(() => change("bad", 0, "add", { spec: promise, origin: { ...origin, scope: "other" } }));
  assert.throws(() => add("bad", { ...promise, owner: "password=synthetic" }));
  add();
  note("trial", "另一项目", [], "other");
  assert.deepEqual(focus.show(home, "other"), []);
  note("trial", "修订前提", []);
  assert.throws(() => add("stale"));
  assert.equal(show().state, "review");
});
