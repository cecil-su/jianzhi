import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const app = await startApplication();
after(() => app.dispose());
const { initialize, status } = app.require("storage");
const { ingest, remember, cursor } = app.require("memory");
const { resume, contribute } = app.require("continuity");
const route = destination("local", "garden/main");
const offer = (basis, summary = "建议周五浇水") => ({
  version: 1, agent: "first", session: "s1", basis, summary,
});
function fresh() {
  const home = mkdtempSync(join(tmpdir(), "jianzhi-continuity-"));
  initialize(home);
  return home;
}

test("independent CLI sessions carry an unlinked correction into a new contribution", () => {
  const home = fresh();
  function cli(args, input) {
    const p = spawnSync(process.execPath, [fileURLToPath(new URL("../dist/index.js", import.meta.url)),
      "--home", home, "--json", ...args], { encoding: "utf8", input: JSON.stringify(input), timeout: 15000 });
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout);
  }
  const scope = ["--scope", route.scope];
  cli(["remember", "下周要给花园浇水。", ...scope]);
  const before = cli(["resume", ...scope]).packet;
  assert.equal(before.state, "initial");
  assert.equal(before.previous, null);
  assert.equal(before.records.length, 1);
  const first = cli(["contribute", ...scope], offer(before.basis));
  assert.equal(first.through, 1);
  assert.equal(first.revision, 1);
  cli(["remember", "改成周三，周五不在家。", ...scope]);
  const next = cli(["resume", ...scope]).packet;
  assert.equal(next.state, "review");
  assert.equal(next.previous.agent, "first");
  assert.equal(next.previous.summary, "建议周五浇水");
  assert.deepEqual(next.records.map(x => x.body), ["改成周三，周五不在家。"]);
  assert.equal(cli(["contribute", ...scope], { ...offer(next.basis, "已改为周三"), agent: "second", session: "s2" }).revision, 2);
  const last = cli(["resume", ...scope]).packet;
  assert.equal(last.state, "unchanged");
  assert.equal(last.previous.summary, "已改为周三");
  assert.equal(last.previous.session, "s2");
  assert.equal(last.previous.through, 2);
  assert.deepEqual(last.records, []);
});

test("read-only snapshot, bounded packets and stale writers cannot advance coverage", () => {
  const home = fresh();
  const file = join(home, "jianzhi.db");
  assert.throws(() => resume(home, route));
  remember(home, route.scope, "先看天气。");
  const bytes = readFileSync(file);
  const initial = resume(home, route);
  assert.equal(Buffer.byteLength(JSON.stringify(initial.packet)), initial.bytes);
  assert.deepEqual(resume(home, route, initial.bytes), initial);
  assert.deepEqual(resume(home, route, initial.bytes - 1), { status: "limited", bytes: 0, packet: null });
  assert.deepEqual(readFileSync(file), bytes);
  for (const budget of [NaN, -1, 1.5, 1048577]) assert.throws(() => resume(home, route, budget));
  const stale = offer(initial.packet.basis);
  remember(home, route.scope, "周五有雨。");
  assert.throws(() => contribute(home, route, stale), /重新接续/);
  assert.equal(status(home).schemaVersion, 3);
  const current = offer(resume(home, route).packet.basis);
  for (const invalid of [{ confirmed: true }, { summary: " " }, { summary: "password=synthetic-secret" },
                          { session: "../foreign" }, { version: 2 }]) {
    assert.throws(() => contribute(home, route, { ...current, ...invalid }), e => !e.message.includes("synthetic-secret"));
  }
  const position = cursor(home, route);
  contribute(home, route, current);
  assert.equal(status(home, { check: true }).schemaVersion, 9);
  assert.deepEqual(cursor(home, route), position);
  assert.throws(() => contribute(home, route, { ...current, session: "concurrent" }), /重新接续/);
  remember(home, route.scope, "另一条反馈".repeat(500));
  assert.equal(resume(home, route, 1024).packet, null);
  assert.equal(resume(home, route).packet.previous.revision, 1);
});

test("source/branch bound handoffs survive external sync without accepting impersonation or removed text", () => {
  const home = fresh();
  const a = destination("journal", route.scope);
  const events = [];
  function add(entries, when = "2026-01-01T00:00:00Z") {
    events.push({ key: "k" + (events.length + 1), occurredAt: when, entries });
    return { version: 1, instance: "book", revision: events.length, events };
  }
  const batch = add([{ ref: "a", kind: "contribution", body: "旧依据" }, { ref: "b", kind: "user", body: "保留" }]);
  const others = [destination("another", a.scope), destination(a.source, "garden/other")];
  for (const r of [a, ...others]) ingest(home, r, batch);
  const { packet } = resume(home, a);
  assert.equal(packet.previous, null);
  assert.deepEqual(packet.records.map(r => r.ref), ["a", "b"]);
  for (const r of others) assert.throws(() => contribute(home, r, offer(packet.basis)), /重新接续/);
  contribute(home, a, offer(packet.basis, "基于旧依据的推断"));
  for (const r of others) assert.equal(resume(home, r).packet.previous, null);
  assert.equal(ingest(home, a, batch).addedEvents, 0);
  ingest(home, a, add([{ ref: "a", kind: "fact", body: "新依据" }]));
  const updated = resume(home, a).packet;
  assert.equal(updated.state, "invalidated");
  assert.equal(updated.previous, null);
  assert.deepEqual(updated.records.map(r => r.body), ["保留", "新依据"]);
  contribute(home, a, offer(updated.basis, "新推断"));
  ingest(home, a, add([{ ref: "a", kind: "removed", body: "" }]));
  const removed = resume(home, a);
  assert.equal(removed.packet.state, "invalidated");
  assert.doesNotMatch(JSON.stringify(removed), /依据|推断/);
  assert.equal(removed.packet.records.at(-1).kind, "removed");
  ingest(home, a, add([], "2999-01-01T00:00:00Z"));
  assert.throws(() => resume(home, a), /尚不可见/);
  assert.throws(() => contribute(home, a, offer(removed.packet.basis)), /尚不可见/);
});

test("invalid text cannot replace evidence or advance a handoff through any write path", () => {
  const home = fresh();
  const { capture } = app.require("memory");
  const imported = destination("journal", route.scope), live = destination("chat", route.scope);
  const event = (key, body) => ({ key, occurredAt: "2026-01-01T00:00:00Z",
    entries: [{ ref: "a", kind: "note", body, related: [] }] });
  const first = event("initial", "原始依据🌱");
  const batch = { version: 1, instance: "test", revision: 1, events: [first] };
  remember(home, route.scope, first.entries[0].body, "a");
  ingest(home, imported, batch);
  capture(home, live, "test", first);
  for (const r of [route, imported, live]) {
    assert.equal(resume(home, r).packet.records[0].body, first.entries[0].body);
    contribute(home, r, offer(resume(home, r).packet.basis));
  }
  for (const body of ["前半\0后半", "异常\ud800"]) {
    const bad = event("bad", body);
    assert.throws(() => remember(home, route.scope, body, "a"), /正文/);
    assert.throws(() => ingest(home, imported, { ...batch, revision: 2, events: [first, bad] }), /正文/);
    assert.throws(() => capture(home, live, "test", bad), /正文/);
    for (const r of [route, imported, live]) {
      assert.equal(cursor(home, r).sequence, 1);
      assert.equal(resume(home, r).packet.state, "unchanged");
    }
  }
});

test("live events cannot replace a snapshot, change instance or duplicate keys", () => {
  const home = fresh();
  const { capture } = app.require("memory");
  const live = destination("chat", route.scope);
  const event = { key: "s:1", occurredAt: "2026-01-01T00:00:00Z",
    entries: [{ ref: "s:1", kind: "interactive", body: "原文", related: [] }] };
  const batch = { version: 1, instance: "chat", revision: 1, events: [event] };
  assert.throws(() => capture(home, route, "chat", event));
  const copy = destination("copy", live.scope);
  ingest(home, copy, batch);
  assert.throws(() => capture(home, copy, "chat", { ...event, key: "s:2" }));
  capture(home, live, "chat", event);
  const position = cursor(home, live);
  assert.throws(() => ingest(home, live, batch));
  assert.throws(() => capture(home, live, "other", { ...event, key: "s:2" }));
  assert.throws(() => capture(home, live, "chat", event));
  for (const body of ["password=synthetic-secret", "bad\0text"]) {
    assert.throws(() => capture(home, live, "chat", { ...event, key: "s:2", entries: [{ ...event.entries[0], body }] }));
  }
  assert.deepEqual(cursor(home, live), position);
  assert.equal(capture(home, live, "chat", { ...event, key: "s:2" }).sequence, 2);
});

test("failed first contribution rolls back migration; unknown schemas stop before writes", () => {
  const home = fresh();
  remember(home, route.scope, "安排浇水");
  const proposal = offer(resume(home, route).packet.basis);
  const file = join(home, "jianzhi.db");
  function change(sql) {
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
  }
  change("CREATE TRIGGER deny BEFORE INSERT ON schema_migrations BEGIN SELECT RAISE(ABORT,'denied'); END;");
  assert.throws(() => contribute(home, route, proposal), /denied/);
  assert.equal(status(home).schemaVersion, 3);
  change("DROP TRIGGER deny;");
  contribute(home, route, proposal);
  change("PRAGMA user_version=8");
  const bytes = readFileSync(file);
  assert.throws(() => resume(home, route), /不兼容/);
  assert.throws(() => contribute(home, route, proposal), /不兼容/);
  assert.deepEqual(readFileSync(file), bytes);
});
