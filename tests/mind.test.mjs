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

function feedback({ text, evidence: { ref, sequence } }, interval) {
  return { text, ref, sequence, interval };
}

test("explicit local correction supersedes, invalidates descendants and resists stale inputs", async t => {
  const { home, mind, observe } = await fixture(t);
  const first = observe("meal", "周末想自己做饭");
  const confirm = (v, note) => mind.confirm(home, "main", "cook", v, feedback(note));
  assert.throws(() => confirm(0, { ...first, text: "外卖" }));
  assert.equal(mind.save(home, route, "cook", 0, first).confirmed, undefined);
  assert.equal(confirm(1, first).confirmed, true);
  const child = { ...first, kind: "inference", text: "留时间备菜", basedOn: { id: "cook", version: 2 } };
  assert.throws(() => mind.save(home, route, "guess", 0, { ...child, domain: "business" }));
  mind.save(home, route, "guess", 0, child);
  const indirect = mind.save(home, route, "later", 0, { ...child, text: "提前买菜", basedOn: { id: "guess", version: 1 } });
  await new Promise(resolve => setTimeout(resolve, 5));
  const correction = observe("change", "以后只在周日做饭");
  assert.throws(() => mind.save(home, route, "cook", 2, correction));
  assert.throws(() => confirm(1, correction), /版本冲突/);
  confirm(2, correction);
  assert.throws(() => confirm(3, first), /旧依据/);
  assert.throws(() => mind.save(home, route, "again", 0, child));
  const before = mind.review(home, route, indirect.savedAt);
  assert.deepEqual(before.map(r => r.state), ["superseded", "confirmed", "candidate", "candidate"]);
  const now = mind.review(home, route);
  assert.deepEqual(now.map(r => r.state), ["superseded", "superseded", "review", "review", "confirmed"]);
  assert.equal(now[1].quote, first.text);
  assert.equal(now.at(-1).quote, correction.text);
  observe("change", "更正原文");
  assert.equal(mind.review(home, route).at(-1).state, "review");
});

test("one Saturday exception has its own half-open interval and cannot overwrite a preference", async t => {
  const { home, mind, observe } = await fixture(t);
  const pref = observe("meal", "周末想自己做饭");
  const once = observe("sat", "这周六例外");
  const interval = { from: "2026-12-12T00:00:00+08:00", until: "2026-12-13T00:00:00+08:00" };
  mind.confirm(home, "main", "cook", 0, feedback(pref));
  assert.throws(() => mind.confirm(home, "main", "cook", 1, feedback(once, interval)));
  assert.throws(() => mind.confirm(home, "main", "sat", 0, feedback(once, { ...interval, until: interval.from })));
  const except = mind.confirm(home, "main", "sat", 0, feedback(once, interval));
  const items = mind.review(home, route, except.savedAt);
  assert.equal(items[0].state, "confirmed");
  const { from, until } = except.interval;
  assert.equal(items[1].state, from <= except.savedAt && except.savedAt < until ? "confirmed" : "outside");
  assert.equal(items[1].interval.until, "2026-12-12T16:00:00.000Z");
});

function simulated(model, propose, permits = () => true) {
  return [{ model, propose }, { permits, signal: new AbortController().signal }];
}

test("one authorized quote per proposal; provider cannot confer confirmation or replace it", async t => {
  const { home, mind, observe } = await fixture(t);
  const note = observe("food", "我自己准备午餐");
  const secret = observe("private", "不发送其他记录");
  const request = { evidence: note.evidence, id: "food", domain: "personal", expected: 0, model: "sim1" };
  const run = provider => mind.extract(home, route, request, ...provider);
  let calls = 0;
  const propose = async (...args) => {
    assert.deepEqual(args, [note.text]);
    calls++;
    return { text: "可能喜欢做饭" };
  };
  await assert.rejects(run(simulated("sim1", propose, () => false)));
  await assert.rejects(run(simulated("sim2", propose)));
  await assert.rejects(mind.extract(home, destination("local", "office"), request, ...simulated("sim1", propose)));
  assert.equal(calls, 0);
  const forged = { model: "sim1", permits: () => true, propose };
  await assert.rejects(mind.extract(home, route, request, forged,
    { signal: new AbortController().signal, permits: () => false }));
  assert.equal(calls, 0);
  await assert.rejects(run(simulated("sim1", async () => { throw new Error("private"); })),
    err => !err.message.includes("private"));
  for (const extra of [{ confirmed: true }, { evidence: secret.evidence }, { kind: "observation" }, { allow: true }]) {
    await assert.rejects(run(simulated("sim1", async () => ({ text: "重述", ...extra }))));
  }
  assert.equal(await run(simulated("sim1", async () => null)), null);
  assert.deepEqual(mind.history(home, route), []);
  const result = await run(simulated("sim1", propose, r => r.evidence.eventKey === note.evidence.eventKey));
  assert.equal(result.author, "ai");
  assert.equal(result.model, "sim1");
  assert.deepEqual(mind.personal(home, route), []);
  const confirmed = mind.confirm(home, "main", "food", 1, feedback(note));
  const second = simulated("sim2", propose);
  await assert.rejects(mind.extract(home, route, { ...request, expected: 2, model: "sim2" }, ...second));
  assert.equal(calls, 1);
  await mind.extract(home, route, { ...request, id: "other", model: "sim2" }, ...second);
  assert.equal(calls, 2);
  assert.deepEqual(mind.personal(home, route).map(r => r.text), [confirmed.text]);
});

for (const change of ["revoke", "cursor", "decision", "dispose"]) {
  test(`discard a late proposal on ${change} without holding a write transaction`, async t => {
    const { runtime, home, mind, observe } = await fixture(t);
    const note = observe("test", "合成原文");
    const input = { model: "mock", domain: "personal", evidence: note.evidence, expected: 0, id: "test" };
    let allowed = true;
    const provider = simulated("mock", async () => {
      if (change === "revoke") allowed = false;
      if (change === "cursor") observe("test", "更正");
      if (change === "decision") mind.confirm(home, "main", "test", 0, feedback(note));
      if (change === "dispose") await runtime.dispose();
      return { text: "迟到的结论" };
    }, () => allowed);
    await assert.rejects(mind.extract(home, route, input, ...provider));
    assert.equal(mind.history(home, route).length, change === "decision" ? 1 : 0);
    assert.ok(!mind.history(home, route).some(r => r.model));
  });
}

test("replay uses the exact Saturday boundaries and never promotes an exception to a permanent preference", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-11T12:00:00Z") });
  const { home, mind, observe } = await fixture(t);
  const interval = { from: "2026-12-12T00:00:00+08:00", until: "2026-12-13T00:00:00+08:00" };
  mind.confirm(home, "main", "cook", 0, feedback(observe("meal", "周末自己做饭")));
  mind.confirm(home, "main", "once", 0, feedback(observe("sat", "这周六例外"), interval));
  const ids = at => mind.personal(home, route, at).map(r => r.id);
  assert.deepEqual(ids(), ["cook"]);
  t.mock.timers.setTime(Date.parse(interval.until));
  assert.deepEqual(ids(interval.from), ["cook", "once"]);
  assert.deepEqual(ids(interval.until), ["cook"]);
});

test("paired synthetic replay: top quote vs one confirmed topic under the same one-quote limit", async t => {
  const { home, mind, runtime, observe } = await fixture(t);
  const retrieval = runtime.require("retrieval");
  const baseline = { hit: 0, misuse: 0, missing: 0, bytes: 0 };
  const augmented = { ...baseline };
  const extraction = { calls: 0, inputBytes: 0, outputBytes: 0 };
  function score(total, quote, expected) {
    total.bytes += Buffer.byteLength(quote ?? "");
    if (!quote) total.missing++;
    else if (quote === expected) total.hit++;
    else total.misuse++;
  }
  function compare(query, expected) {
    const top = retrieval.recall(home, route, query).records[0]?.body;
    const current = mind.personal(home, route).find(r => r.id === "cook");
    score(baseline, top, expected);
    score(augmented, current?.quote ?? top, expected);
  }
  const original = observe("pref", "周末自己做饭");
  mind.confirm(home, "main", "cook", 0, feedback(original));
  compare("周末", original.text);
  const next = observe("changed", "仅周日下厨");
  mind.confirm(home, "main", "cook", 1, feedback(next));
  compare("周末", next.text);
  compare("用餐偏好", next.text);
  const business = observe("order", "周末项目订餐");
  const provider = simulated("mock", async quote => {
    const reply = { text: "项目可能需要团餐" };
    extraction.calls++;
    extraction.inputBytes += Buffer.byteLength(quote);
    extraction.outputBytes += Buffer.byteLength(JSON.stringify(reply));
    return reply;
  });
  await mind.extract(home, route, { id: "work", domain: "business", model: "mock",
    expected: 0, evidence: business.evidence }, ...provider);
  compare("周末", next.text);
  observe("other", "周末外部项目", "office");
  assert.deepEqual(mind.personal(home, destination("local", "office")), []);
  assert.deepEqual(mind.personal(home, route).map(r => r.id), ["cook"]);
  t.diagnostic(JSON.stringify({ baseline, augmented, extraction }));
  assert.deepEqual([baseline.hit, baseline.misuse, baseline.missing], [1, 2, 1]);
  assert.deepEqual([augmented.hit, augmented.misuse, augmented.missing], [4, 0, 0]);
  assert.equal(extraction.calls, 1);
});
