import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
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
