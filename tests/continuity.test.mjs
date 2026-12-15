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
const { resume, contribute, history, review } = app.require("continuity");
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
  const page = cli(["history", ...scope, "--order", "newer", "--limit", "1", "--chars", "3"]);
  assert.equal(page.records[0].text, "下周要");
  assert.equal(page.next, next.records[0].ref);
  assert.equal(cli(["history", ...scope, "--start", page.next, "--head", String(page.head)]).records[0].text,
    "改成周三，周五不在家。");
  assert.deepEqual(cli(["resume", ...scope]).packet, last);
  remember(home, route.scope, "补".repeat(26000));
  const firstPage = cli(["review", ...scope]);
  assert.equal(firstPage.previous.summary, "已改为周三");
  assert.equal(firstPage.status, "more");
  const end = cli(["review", ...scope, "--after", firstPage.next]);
  assert.equal(end.status, "complete");
  assert.equal(cli(["contribute", ...scope], offer(end.basis, "已复核补充")).through, 3);
});

test("sequential review covers oversized evidence exactly, including escaped text and same-event links", () => {
  const home = fresh();
  const target = destination("journal", route.scope);
  const links = Array.from({ length: 256 }, (_, i) => "树".repeat(150) + i);
  const entries = links.map(ref => ({ ref, kind: "fact", body: "种子" }));
  const body = '🌱"\\\u0001'.repeat(51000);
  entries.push({ ref: "large", kind: "fact", body, related: links },
    { ref: "tail", kind: "fact", body: "土".repeat(200000) });
  ingest(home, target, { version: 1, instance: "book", revision: 1, events: [
    { key: "one", occurredAt: "2026-01-01T00:00:00Z", entries },
  ] });
  assert.equal(resume(home, target, 1048576).status, "limited");
  assert.ok(app.available("continuity.review"));
  let page = review(home, target);
  const first = page.next;
  assert.equal(page.status, "more");
  assert.throws(() => review(home, target, "1" + first), /复核/);
  assert.throws(() => contribute(home, target, offer(first)));
  const records = [];
  for (;;) {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 60 * 1024);
    for (const r of page.records) {
      if (r.part === 0) records.push({ ref: r.ref, body: "", related: [] });
      const record = records.at(-1);
      assert.equal(record.ref, r.ref);
      assert.ok(r.body.isWellFormed());
      record.body += r.body;
      record.related.push(...r.related);
    }
    if (!page.next) break;
    assert.equal(page.basis, undefined);
    page = review(home, target, page.next);
  }
  assert.equal(status(home).schemaVersion, 3);
  assert.deepEqual(records, entries.map(({ ref, body, related = [] }) => ({ ref, body, related })));
  const input = offer(page.basis, "证据已核对");
  assert.equal(contribute(home, target, input).through, 1);
  assert.throws(() => contribute(home, target, input), /重新接续/);
  assert.throws(() => review(home, target, first), /复核/);
  assert.equal(resume(home, target).packet.previous.summary, input.summary);
});

test("review cannot cross a correction or grant change, or resurrect a retired summary", () => {
  const home = fresh();
  const privacy = app.require("storage").privacy;
  remember(home, route.scope, "旧决定", "plan");
  contribute(home, route, offer(resume(home, route).packet.basis));
  remember(home, route.scope, "补".repeat(26000));
  const read = after => review(home, route, after);
  const a = read();
  const stale = read(a.next).basis;
  remember(home, route.scope, "已取消", "plan");
  assert.throws(() => read(a.next), /复核/);
  assert.throws(() => contribute(home, route, offer(stale)), /重新接续/);
  const b = read();
  assert.equal(b.state, "invalidated");
  assert.equal(b.previous, null);
  assert.equal(read(b.next).records.at(-1).body, "已取消");
  const before = read(b.next).basis;
  privacy.change(home, route, "pause");
  assert.throws(() => read(b.next));
  privacy.change(home, route, "unpause");
  assert.throws(() => read(b.next), /复核/);
  assert.throws(() => contribute(home, route, offer(before)), /重新接续/);
  privacy.change(home, route, "revoke");
  assert.throws(() => read());
});

test("history pages skip retired versions, preserve tied event order and guard chunk reads", () => {
  const home = fresh();
  const scope = destination("pi", "garden");
  const put = (key, entries) => app.require("memory").capture(home, scope, "live", {
    key, occurredAt: new Date().toISOString(),
    entries: entries.map(([ref, kind, body]) => ({ ref, kind, body, related: [] })),
  });
  put("one", [["a", "note", "旧消息"], ["b", "note", "花🌱园"], ["c", "note", "已删"]]);
  put("two", [["c", "removed", ""], ["a", "answer", "新消息"], ["d", "note", "NEW"]]);
  assert.equal(app.available("continuity.history"), true);
  const read = opts => history(home, scope, opts);
  assert.deepEqual(read().records.map(r => r.ref), ["d", "a", "b"]);
  assert.equal(read({ query: "旧消息" }).status, "empty");
  assert.equal(read({ start: "c" }).status, "invalidated");
  assert.equal(read({ query: "Ｎｅｗ" }).records[0].ref, "d");
  const opts = { order: "newer", limit: 1, chars: 2 };
  const first = read(opts);
  assert.equal(first.next, "a");
  assert.equal(first.records[0].text, "花🌱");
  const chunk = { ...opts, start: "b", head: first.head, offset: first.records[0].nextOffset };
  assert.equal(read(chunk).records[0].text, "园");
  assert.equal(read({ ...opts, start: first.next }).next, "d");
  assert.equal(read({ ...opts, kind: "note" }).next, "d");
  for (const bad of [{ limit: 41 }, { chars: 0 }, { offset: 1 }, { scope: "other" }]) {
    assert.throws(() => read(bad));
  }
  put("three", [["b", "note", "替换"]]);
  assert.equal(read(chunk).status, "invalidated");
  assert.equal(read({ ...chunk, head: 3, kind: "answer" }).status, "invalidated");
  assert.equal(read().basis, undefined);
  assert.throws(() => history(home, route));
});

test("history fits escaped previews to the byte budget without dropping the next record", () => {
  const home = fresh();
  for (const ref of ["one", "two", "three"]) remember(home, route.scope, "\u0001".repeat(8000), ref);
  const page = history(home, route, { chars: 8000 });
  assert.equal(page.records.length, 1);
  assert.equal(page.next, "two");
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 65536);
  assert.equal(history(home, route, { start: page.next }).records[0].ref, "two");
  assert.equal(resume(home, route, 65536).status, "limited");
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
  assert.throws(() => history(home, a), /尚不可见/);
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
