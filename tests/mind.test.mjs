import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const route = destination();
function fixture(t) {
  return startApplication().then(runtime => {
    t.after(() => runtime.dispose());
    const home = mkdtempSync(join(tmpdir(), "jianzhi-mind-"));
    const storage = runtime.require("storage");
    const memory = runtime.require("memory");
    const mind = runtime.require("mind");
    storage.initialize(home);
    function observe(ref, text, scope = "main") {
      const { sequence } = memory.remember(home, scope, text, ref);
      const stream = destination("local", scope);
      const { eventKey } = storage.read(home, stream, null, v => v.rows[0]);
      return { domain: "personal", kind: "observation", text,
        evidence: { ...stream, instance: "local", ref, eventKey, sequence } };
    }
    return { runtime, home, storage, memory, mind, observe };
  });
}

test("exact revision, stream identity and full quote are required; notes cannot self-confirm", async t => {
  const { home, storage, mind, observe } = await fixture(t);
  const first = observe("meal", "周末想自己做饭");
  const other = observe("meal", "项目订餐", "office");
  const check = input => mind.check(home, route, input);
  assert.equal(check(first).speaker, "unverified");
  assert.equal(check({ ...first, kind: "inference", text: "偏爱做饭" }).author, "ai");
  for (const patch of [{ ref: "other" }, { sequence: 2 }, { instance: "other" }, { eventKey: "fake" }]) {
    assert.throws(() => check({ ...first, evidence: { ...first.evidence, ...patch } }));
  }
  for (const patch of [other, { text: "想自己做饭" }, { speaker: "user" }, { confirmed: true },
    { kind: "decision" }, { domain: "other" }, { kind: "inference", text: "api_key=private" }]) {
    assert.throws(() => check({ ...first, ...patch }));
  }
  assert.throws(() => mind.check(home, route, first, "2000-01-01T00:00:00Z"));
  observe("meal", "这周六例外");
  assert.throws(() => check(first));
  assert.equal(storage.status(home).schemaVersion, 3);
});

test("external tags confer no identity; local learning and source availability both gate evidence", async t => {
  const { home, memory, mind } = await fixture(t);
  const stream = destination("import");
  const old = "2001-01-01T00:00:00Z";
  const event = { key: "one", occurredAt: old, entries: [{ ref: "r", kind: "user", body: "原话" }] };
  const evidence = { ...stream, instance: "a", sequence: 1, eventKey: "one", ref: "r" };
  const claim = { evidence, domain: "personal", kind: "observation", text: "原话" };
  const events = [event];
  const sync = () => memory.ingest(home, stream, { version: 1, instance: "a", revision: events.length, events });
  sync();
  assert.equal(mind.check(home, stream, claim).speaker, "external");
  assert.throws(() => mind.check(home, stream, claim, old));
  events.push({ ...event, key: "two", entries: [{ ref: "r", kind: "removed", body: "" }] });
  events.push({ ...event, key: "three", availableAt: "2099-01-01T00:00:00Z" });
  sync();
  assert.throws(() => mind.check(home, stream, claim));
  assert.throws(() => mind.check(home, stream, { ...claim, evidence: { ...evidence, sequence: 3, eventKey: "three" } }));
});

test("lazy v3 upgrade, idempotent save, time replay, conflict and compensating restore", async t => {
  const { home, runtime, storage, mind, observe } = await fixture(t);
  const note = observe("meal", "周末想自己做饭");
  const save = (v, input) => mind.save(home, route, "cook", v, input);
  const past = mind.history(home, route);
  assert.deepEqual(past, []);
  assert.throws(() => save(1, note));
  assert.equal(storage.status(home).schemaVersion, 3);
  const one = save(0, note);
  assert.equal(storage.status(home, { check: true }).schemaVersion, 4);
  assert.deepEqual(save(0, note), one);
  assert.equal(runtime.require("retrieval").recall(home, route, "周末").records[0].body, note.text);
  await new Promise(resolve => setTimeout(resolve, 5));
  const next = observe("meal2", "周末想骑车");
  const two = save(1, next);
  assert.throws(() => save(1, note), /版本冲突/);
  assert.deepEqual(mind.history(home, route, one.savedAt), [one]);
  const three = mind.restore(home, route, "cook", 2, 1);
  assert.equal(three.restoredFrom, 1);
  assert.equal(three.text, note.text);
  assert.deepEqual(mind.history(home, route), [one, two, three]);
  assert.throws(() => mind.restore(home, route, "cook", 3, 99));
});

test("a failed first commit rolls back schema and history; future database stays byte-identical", async t => {
  const { home, storage, mind, observe } = await fixture(t);
  const note = observe("x", "测试");
  assert.throws(() => storage.journal(home, route, "write", view => {
    view.append({ ...note, id: "x", version: 1, savedAt: view.now });
    throw new Error("after insert");
  }), /after insert/);
  assert.equal(storage.status(home).schemaVersion, 3);
  assert.deepEqual(mind.history(home, route), []);
  const file = join(home, "jianzhi.db");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA user_version=99");
  db.close();
  const bytes = readFileSync(file);
  assert.throws(() => mind.save(home, route, "x", 0, note));
  assert.deepEqual(readFileSync(file), bytes);
});
