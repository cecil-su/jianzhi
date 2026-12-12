import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const route = destination();
async function fixture(t, version) {
  const runtime = await startApplication();
  t.after(() => runtime.dispose());
  const home = mkdtempSync(join(tmpdir(), "jianzhi-research-"));
  const storage = runtime.require("storage");
  const mind = runtime.require("mind");
  const focus = runtime.require("focus");
  storage.initialize(home);
  const text = "想研究周末的安排";
  const { ref, sequence } = runtime.require("memory").remember(home, route.scope, text, "weekend");
  if (version >= 4) mind.confirm(home, route.scope, "plan", 0, { ref, sequence, text });
  if (version >= 5) focus.change(home, route.scope, "study", 0, {
    action: "add", spec: { kind: "question" }, origin: { ref, sequence },
  });
  const research = (mode, action) => storage.research(home, route, mode, action);
  const snapshot = () => [storage.cursor(home, route), mind.history(home, route), focus.show(home, route.scope)];
  return { home, storage, research, snapshot };
}

function reserve(view) {
  const { eventKey, ref, sequence } = view.rows[0];
  const run = {
    id: "test", version: 1, savedAt: view.now, scope: route.scope, model: "mock", status: "reserved",
    kind: "question", origin: { ...route, instance: view.instance, ref, sequence, eventKey },
    budget: { calls: 1, bytes: 4096, timeoutMs: 500 }, evidence: [], fingerprint: "synthetic",
    usage: { calls: null, inputBytes: 0, outputBytes: null, elapsedMs: 0 }, communication: "silent",
  };
  view.append(run);
  return run;
}

for (const version of [3, 4, 5]) {
  test(`research upgrades v${version} only on synchronous commit and retains prior data`, async t => {
    const { home, storage, research, snapshot } = await fixture(t, version);
    const before = snapshot();
    assert.deepEqual(research("read", view => view.runs), []);
    assert.throws(() => research("read", reserve), /只读/);
    assert.throws(() => research("write", async view => reserve(view)), /同步/);
    assert.equal(storage.status(home).schemaVersion, version);
    const run = research("write", reserve);
    assert.equal(storage.status(home, { check: true }).schemaVersion, 6);
    assert.deepEqual(snapshot(), before);
    research("read", view => {
      assert.deepEqual(view.runs, [run]);
      assert.deepEqual(view.position, before[0]);
      assert.deepEqual(view.focuses.map(r => r.id), version === 5 ? ["study"] : []);
      assert.equal(view.body(view.rows[0].id), "想研究周末的安排");
    });
  });
}

test("research refuses an unknown schema without modifying the database", async t => {
  const { home, research } = await fixture(t, 3);
  const path = join(home, "jianzhi.db");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA user_version=99");
  db.close();
  const before = readFileSync(path);
  assert.throws(() => research("write", reserve), /版本不兼容/);
  assert.deepEqual(readFileSync(path), before);
});
