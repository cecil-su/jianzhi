import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";
import { sha } from "./shadow-fixture.mjs";

const app = await startApplication();
after(() => app.dispose());
const storage = app.require("storage");
const host = { agent: "demo", session: "s", branch: "current", turn: "one" };
const question = "周末怎么安排？";
const envelope = { version: 1, ...host, parts: [
  { kind: "history", text: "绘画" }, { kind: "user", text: question }, { kind: "derived", text: "舞蹈" },
] };
const grant = { ...host, allow: "local.context", scope: "main", bytes: 4096, term: "周末", userHash: sha(question) };

function setup(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "jianzhi-context-"));
  t.after(() => dir.remove());
  const home = dir.path;
  storage.initialize(home);
  const note = (ref, text, links = []) => {
    const { sequence } = app.require("memory").remember(home, "main", text, ref, links);
    return { ref, sequence, text };
  };
  const confirm = (key, n, feedback) => app.require("mind").confirm(home, "main", key, n, feedback);
  const read = (patch, input = envelope) =>
    app.require("retrieval").context(home, { ...grant, ...patch }, input);
  return { home, read, note, confirm };
}

test("context follows an explicit correction across refs and keeps revised notices without old text", t => {
  const { read, note, confirm } = setup(t);
  confirm("weekend", 0, note("original", "周末听音乐"));
  confirm("weekend", 1, note("new", "改去公园"));
  assert.equal(read({ strategy: "direct" }).status, "empty");
  const { records } = read().packet;
  assert.equal(records.length, 1);
  assert.equal(records[0].via, "correction");
  assert.deepEqual(records[0].confirmations, [{ id: "weekend", version: 2 }]);
  note("original", "此安排已取消");
  const current = read();
  assert.deepEqual(current.packet.records.map(r => r.text).sort(), ["改去公园", "此安排已取消"].sort());
  assert.doesNotMatch(JSON.stringify(current), /听音乐/);
  assert.equal(read({ bytes: current.bytes - 1 }).status, "limited");
  assert.deepEqual(read({ bytes: current.bytes }), current);
});

test("context respects current intervals, corrections and time even after the latest note was forgotten", t => {
  const start = "2026-10-15T00:00:00.000Z";
  const until = "2026-10-16T00:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(start) });
  const { home, read, note, confirm } = setup(t);
  const interval = { from: start, until };
  confirm("exception", 0, { ...note("plan", "周末去骑车"), interval });
  assert.deepEqual(read().packet.records[0].confirmations, [{ id: "exception", version: 1, interval }]);
  t.mock.timers.setTime(Date.parse(until));
  assert.equal(read().status, "empty");
  note("late", "另外一条记录");
  storage.privacy.forget(home, destination(), "late", 2);
  t.mock.timers.setTime(Date.parse(start));
  assert.throws(() => read());
});

test("context cannot borrow an injected search term, follow expired links, or expose out-of-scope refs", t => {
  const { home, note, read } = setup(t);
  const secret = "other";
  note(secret, "绘画");
  note("two", "带好毛巾", [secret]);
  note("one", "参加游泳课", ["two"]);
  note("start", "周末去上课", ["one"]);
  app.require("memory").remember(home, "elsewhere", "周末去舞蹈班", "start");
  const result = read();
  assert.deepEqual(result.packet.records.map(r => r.evidence.ref), ["start", "one", "two"]);
  assert.doesNotMatch(JSON.stringify(result), /other|绘画|舞蹈/);
  for (const patch of [{ term: "绘画" }, { term: " " }, { source: "local" }, { branch: "fake" },
    { userHash: sha("周末") }, { bytes: 65537 }, { allow: "local.assess" }]) assert.throws(() => read(patch));
  note("start", "安排待定");
  assert.deepEqual(read().packet.records.map(r => r.via), ["revision"]);
  storage.privacy.forget(home, destination(), "start", 5);
  assert.equal(read().status, "empty");
  storage.privacy.revoke(home, destination());
  assert.throws(() => read());
});

test("context refuses incomplete evidence over the record or serialized byte budget", t => {
  const { note, read } = setup(t);
  note("plan", "周末看展");
  note("change", "另行通知".repeat(400), ["plan"]);
  assert.deepEqual(read(), { status: "limited", bytes: 0, packet: null });
  assert.equal(read({ bytes: 65536 }).packet.records.length, 2);
  for (let i = 0; i < 19; i++) note("n" + i, "周末新增记录");
  assert.equal(read({ bytes: 65536 }).status, "limited");
});
