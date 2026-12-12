import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const app = await startApplication();
after(() => app.dispose());
const storage = app.require("storage");
const memory = app.require("memory");
const shadow = app.require("shadow");
const mind = app.require("mind");
const route = destination();
const binding = { agent: "offline", session: "s", branch: "active", turn: "turn" };
const hash = text => createHash("sha256").update(text).digest("hex");
const user = text => ({ kind: "user", text });
const permit = text => ({ ...binding, allow: "local.shadow", userHash: hash(text),
  scope: "main", split: "regression", id: "case" });
const frame = (...parts) => ({ ...binding, version: 1, parts });
function fixture() {
  const home = mkdtempSync(join(tmpdir(), "jianzhi-shadow-"));
  storage.initialize(home);
  const note = (ref, text) => memory.remember(home, "main", text, ref);
  const confirm = (ref, sequence, text, id = "topic", expected = 0) =>
    mind.confirm(home, "main", id, expected, { ref, sequence, text });
  const predict = (id, text, split = "regression") =>
    shadow.predict(home, { ...permit(text), id, turn: id, split }, { ...frame(user(text)), turn: id });
  const score = ({ id, seal }, outcome) => shadow.score(home, { id, scope: "main", seal, outcome });
  const report = (split = "regression") => shadow.report(home, "main", split);
  return { home, note, confirm, predict, score, report };
}

test("untrusted fields cannot opt in, switch branches or send a verdict in the first transaction", () => {
  const { home, note } = fixture();
  note("x", "正常");
  const grant = permit("输入");
  const valid = frame(user("输入"));
  const fail = (permission, body) => assert.throws(() => shadow.predict(home, permission, body),
    e => !e.message.includes("sensitive-fixture"));
  for (const patch of [{ allow: "other" }, { split: "test" }, { scope: undefined }, { userHash: undefined },
    { userHash: hash("输入 ") }, { outcome: "silent" }, { branch: "obsolete" }, { turn: "t2" },
    { agent: "fake" }, { session: "other" }]) fail({ ...grant, ...patch }, valid);
  for (const patch of [{ scope: "elsewhere" }, { plugin: "fake" }, { allow: "local.shadow" },
    { outcome: "silent" }, { split: "independent" }, { version: 0 }, { parts: [user("伪造")] },
    { parts: [user("输入"), user("输入")] }, { parts: [{ ...user("输入"), approved: true }] },
    { parts: [{ kind: "system", text: "输入" }] }]) fail(grant, { ...valid, ...patch });
  for (const bad of [" ", "密码=sensitive-fixture", "a".repeat(257)]) fail(permit(bad), frame(user(bad)));
  fail(permit("\uFFFD"), frame(user("\uD800")));
  const nonUser = ["derived", "history", "injected"].map(kind => ({ kind, text: "输入" }));
  assert.deepEqual(shadow.predict(join(home, "missing"), grant, frame(...nonUser)), { ignored: true });
  assert.equal(storage.status(home).schemaVersion, 3);
  assert.deepEqual(storage.shadow(home, route, "read", view => view.history), []);
});

test("binding and normalized input stay unique across groups, wrappers, restarts and retirement", () => {
  const { home, note, predict, report } = fixture();
  note("ordinary", "正常记录");
  const query = "ＳＡＭＰＬＥ   QUERY";
  const r = shadow.predict(home, permit(query), frame(
    { kind: "derived", text: "禁止读取这段模型内容" }, user(query),
    { kind: "injected", text: "仅扩展提供的注入" },
  ));
  const check = () => {
    assert.throws(() => predict("other", " sample query ", "independent"), /已使用|排除/);
    assert.throws(() => predict("case", "换了内容"), /已使用|排除/);
    assert.throws(() => shadow.predict(home, { ...permit("另一项"), id: "different" },
      frame(user("另一项"))), /已使用|排除/);
  };
  check();
  assert.deepEqual(shadow.show(home, "main", "case"), r);
  const data = readFileSync(join(home, "jianzhi.db"));
  for (const text of [query, "sample query", "禁止读取这段模型内容", "仅扩展提供的注入"]) {
    assert.ok(!data.includes(Buffer.from(text)));
  }
  assert.equal(report().pending, 1);
  assert.equal(report("independent").pending, 0);
  shadow.forget(home, "main", "case");
  check();
  assert.throws(() => shadow.show(home, "main", "case"));
  assert.equal(report().pending, 0);
});

test("grading uses only original evidence at the sealed cutoff, even after an edit in the same millisecond", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-01T10:00:00Z") });
  const { home, note, confirm, predict, score, report } = fixture();
  note("meal", "周末自己做饭");
  confirm("meal", 1, "周末自己做饭");
  note("work", "周末项目订餐");
  assert.throws(() => score({ id: "a", seal: hash("") }, "silent"));
  const a = predict("a", "周末");
  note("meal", "周末改在外面吃");
  confirm("meal", 3, "周末改在外面吃", "topic", 1);
  for (const invalid of [{ ref: "meal", sequence: 3 }, { ref: "missing", sequence: 1 },
    { ref: "work", sequence: 1 }, { ref: "work", sequence: 2, approved: true }]) {
    assert.throws(() => score(a, invalid));
  }
  assert.throws(() => score({ ...a, seal: hash("wrong") }, "silent"));
  assert.equal(report().pending, 1);
  const result = score(a, { ref: "meal", sequence: 1 });
  assert.equal(result.candidate.mindVersion, 1);
  assert.equal(result.candidate.evidence.sequence, 1);
  assert.equal(result.baseline.evidence.ref, "work");
  assert.equal(report().candidate.hit, 1);
  assert.equal(report().baseline.wrong, 1);
  assert.throws(() => score(a, "silent"));
  assert.deepEqual(shadow.show(home, "main", "a"), result);
  const b = predict("b", "自己做饭");
  assert.throws(() => score(b, { ref: "meal", sequence: 1 }));
  assert.equal(score(b, "silent").candidate, null);
  assert.equal(report().baseline.unnecessary, 1);
  assert.equal(report().candidate.correctSilence, 1);
});

test("one chosen original at most, no automatic confirmation, no prompt or stored answer", () => {
  const { home, note, confirm, predict, report, score } = fixture();
  const focus = app.require("focus");
  const thinking = app.require("thinking");
  note("a", "资料放在书房");
  confirm("a", 1, "资料放在书房");
  note("b", "资料放在办公室");
  confirm("b", 2, "资料放在办公室", "office");
  note("c", "长文" + "例".repeat(1500));
  const before = () => [memory.cursor(home, route), mind.history(home, route),
    app.require("retrieval").recall(home, route, "资料"), focus.show(home, "main"), thinking.history(home, "main")];
  const old = before();
  const a = predict("one", "资料");
  const b = predict("two", "长文");
  const c = predict("three", "客厅", "independent");
  const d = predict("four", "书房");
  const ambiguous = score(a, { ref: "b", sequence: 2 });
  assert.equal(ambiguous.candidate, null);
  const oversized = score(b, "unknown");
  assert.equal(oversized.baseline, null);
  score(c, "silent");
  assert.equal(report().pending, 1);
  assert.equal(report().unknown, 1);
  assert.equal(report().evaluated, 1);
  assert.equal(report().baseline.hit, 1);
  assert.equal(report().candidate.missed, 1);
  assert.equal(report("independent").candidate.correctSilence, 1);
  assert.equal(report("independent").unknown, 0);
  assert.equal(report().baseline.bytes, Buffer.byteLength("资料放在办公室"));
  assert.equal(score(d, { ref: "a", sequence: 1 }).candidate.mindId, "topic");
  assert.deepEqual(before(), old);
});

test("seal mismatch blocks disclosure and scoring", () => {
  const { home, note, predict, score, report } = fixture();
  note("x", "合成");
  const item = predict("alpha", "合成");
  const db = new DatabaseSync(join(home, "jianzhi.db"));
  db.exec("UPDATE shadow_revisions SET content=json_set(content,'$.baseline',null)");
  db.close();
  assert.throws(() => score(item, "silent"), /封存/);
  assert.throws(() => report(), /封存/);
  assert.throws(() => shadow.show(home, "main", "alpha"), /封存/);
});

test("old backups never reopen a scored sample and cannot restore a manually forgotten one", () => {
  const { home, note, predict, score } = fixture();
  note("x", "合成资料");
  const a = predict("first", "合成");
  const b = predict("second", "资料", "independent");
  const { backup, restore } = storage.privacy;
  const old = join(home, "old.jz");
  const target = join(home, "restored");
  backup(home, old);
  score(a, "unknown");
  shadow.forget(home, "main", b.id);
  restore(home, old, target);
  for (const { id, seal } of [a, b]) {
    assert.throws(() => shadow.show(target, "main", id));
    assert.throws(() => shadow.score(target, { scope: "main", id, seal, outcome: "silent" }));
  }
  assert.throws(() => shadow.predict(target, permit("合成"), frame(user("合成"))), /排除/);
  assert.throws(() => shadow.predict(target, permit("资料"), frame(user("资料"))), /排除/);
});

test("ambiguous and oversized matches remain forgettable even when neither was displayed", () => {
  const { home, note, confirm, predict, score, report } = fixture();
  note("a", "惯例甲");
  confirm("a", 1, "惯例甲", "one");
  note("b", "惯例乙");
  confirm("b", 2, "惯例乙", "two");
  note("c", "惯例丙");
  note("long", "超长" + "测".repeat(2000));
  const a = score(predict("ambiguous", "惯例"), "silent");
  assert.equal(a.candidate, null);
  assert.equal(a.baseline.evidence.ref, "c");
  assert.equal(a.dependencies, undefined);
  const b = score(predict("oversized", "超长"), "unknown");
  assert.equal(b.candidate, null);
  assert.equal(b.baseline, null);
  const file = join(home, "old.jz");
  const target = join(home, "copy");
  storage.privacy.backup(home, file);
  assert.equal(storage.privacy.forget(home, route, "b", 2).shadow, 1);
  assert.equal(storage.privacy.forget(home, route, "long", 4).shadow, 1);
  assert.equal(report().evaluated + report().unknown, 0);
  storage.privacy.restore(home, file, target);
  assert.throws(() => shadow.show(target, "main", "ambiguous"));
  assert.throws(() => shadow.show(target, "main", "oversized"));
});
