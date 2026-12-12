import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { recall } from "../dist/memory/recall.js";
import { sync } from "../dist/memory/sync.js";
import { initialize, status } from "../dist/storage/database.js";

const time = n => `2026-01-01T00:00:${String(n).padStart(2, "0")}.000Z`;
function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "jianzhi-memory-"));
  initialize(dir);
  return dir;
}

function fixture(taskId = 1) {
  const task = { id: taskId, version: 0, createdAt: time(1) };
  const snapshot = { task, deletion: null, history: [], notes: [], checkpoints: [] };
  function event(changeType, payload) {
    const sequence = ++task.version;
    snapshot.history.push({ taskId, id: 100 * taskId + sequence, sequence, changeType, payload,
      occurredAt: time(sequence) });
  }
  function note(text, noteType = "decision", createdAt = time(task.version + 1)) {
    const id = snapshot.notes.length + 1;
    snapshot.notes.push({ id, taskId, noteType, createdAt, text });
    event("task.noted", { noteId: id, noteType });
  }
  function work(title, answer = "", evidence = ["Note 1"]) {
    const requirements = title ? [{
      id: "R1", title, acceptanceCriteria: "分批运行", status: "todo", result: "", nextStep: "", evidence: [],
    }] : [];
    const confirmations = title ? [{
      id: "Q1", requirementIds: ["R1"], evidence, question: "何时执行？", recommendation: "周三",
      answer, impact: "报表", status: answer ? "resolved" : "open",
    }] : [];
    event("task.work_updated", { work: { formatVersion: 1, requirements, confirmations } });
  }
  event("task.created", { title: "项目" });
  const source = { identity: "fixture", current: () => ({ ...task }), snapshot: () => snapshot };
  return { task, snapshot, source, event, note, work };
}

test("repeat skips the audit; same-task paths link notes, decisions and requirements in both directions", () => {
  const home = fresh();
  const a = fixture();
  a.note("连续中文草稿功能；ＡＢＣ-42");
  a.work("月报");
  assert.deepEqual(sync(home, a.source, 1), {
    taskId: 1, version: 3, sequence: 3, addedEvents: 3, addedRecords: 4,
  });
  assert.equal(sync(home, { ...a.source, snapshot: () => assert.fail() }, 1).addedEvents, 0);
  const b = fixture(2);
  b.note("另一项草稿不可串入");
  b.work("周报", "星期一", ["#1 Note 1"]);
  sync(home, b.source, 2);
  for (const query of ["草稿", "稿", "ABC-42", "note:1", "连续中文"]) {
    const { records } = recall(home, 1, query);
    assert.deepEqual(records.map(r => r.reason), ["match", "linked", "linked"]);
    assert.equal(records[0].historyId, 102);
    assert.equal(records[2].ref, "requirement:R1");
    assert.doesNotMatch(JSON.stringify(records), /另一项/);
  }
  assert.equal(recall(home, 2, "周报").records.at(-1).reason, "task-context");
  assert.equal(recall(home, 1, "月报").records.at(-1).reason, "linked");
  assert.deepEqual(recall(home, 1, '" OR *').records, []);
  assert.throws(() => recall(home, 3, "草稿"));
});

test("snapshot revisions, tombstones and time cutoffs do not leak future work", () => {
  const home = fresh();
  const f = fixture();
  f.work("旧做法");
  sync(home, f.source, 1);
  f.work("新做法", "改为周五");
  f.work("新做法", "改为周五");
  assert.equal(sync(home, f.source, 1).addedRecords, 2);
  const old = recall(home, 1, "旧做法", "2026-01-01T08:00:02+08:00");
  assert.equal(old.records[0].replacedBySequence, null);
  assert.doesNotMatch(JSON.stringify(old), /新做法|改为周五/);
  const now = recall(home, 1, "旧做法");
  assert.equal(now.records[0].replacedBySequence, 3);
  assert.equal(now.records[1].reason, "revision");
  assert.match(now.records[2].body, /答复：改为周五/);
  assert.throws(() => recall(home, 1, "月报", "2026-01-01"));
  f.work(null);
  sync(home, f.source, 1);
  const removed = recall(home, 1, "旧做法");
  assert.equal(removed.records[1].kind, "removed");
  assert.equal(removed.records[0].replacedBySequence, 5);
  assert.deepEqual(recall(home, 1, "旧做法", time(2)), old);
});

test("late notes and checkpoints become visible only with their source content", () => {
  const home = fresh();
  const f = fixture();
  f.note("晚到记录", "risk", time(4));
  f.snapshot.checkpoints.push({ id: "cp", taskId: 1, createdAt: time(5), summary: "验证完成",
    completed: [], decisions: [], pending: [], risks: [], nextStep: "继续" });
  f.event("checkpoint.saved", { checkpointId: "cp" });
  sync(home, f.source, 1);
  assert.deepEqual(recall(home, 1, "晚到", time(3)).records, []);
  assert.equal(recall(home, 1, "晚到", time(4)).records.length, 1);
  assert.equal(recall(home, 1, "晚到", time(5)).records[1].ref, "checkpoint:cp");
});

test("version races, gaps, source changes, credentials and changed prefixes do not advance the cursor", () => {
  const home = fresh();
  const f = fixture();
  f.note("原始依据");
  sync(home, f.source, 1);
  f.note("新资料");
  for (const change of [
    x => { x.history[2].sequence = 7; },
    x => { x.history[2].taskId = 2; },
    x => { x.task.version++; },
    x => { x.notes[0].text = "重写"; },
    x => { x.notes[1].text = "password=synthetic-credential"; },
    x => { x.notes.pop(); },
  ]) {
    const bad = structuredClone(f.snapshot);
    change(bad);
    assert.throws(() => sync(home, { ...f.source, snapshot: () => bad }, 1),
      error => !error.message.includes("synthetic-credential"));
    assert.deepEqual(recall(home, 1, "新资料").records, []);
  }
  assert.throws(() => sync(home, { ...f.source, identity: "other", current: () => assert.fail() }, 1), /来源身份/);
  assert.equal(sync(home, f.source, 1).addedEvents, 1);
});

test("a failed insert rolls back cursor and records; retry can apply the same sequence", () => {
  const home = fresh();
  const f = fixture();
  sync(home, f.source, 1);
  f.note("第一条");
  f.note("第二条");
  const db = new DatabaseSync(join(home, "jianzhi.db"));
  try {
    db.exec(`CREATE TRIGGER interrupt BEFORE INSERT ON records WHEN NEW.sequence=3
      BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
    assert.throws(() => sync(home, f.source, 1), /interrupted/);
    assert.equal(db.prepare("SELECT sequence FROM steward_cursors").get().sequence, 1);
    assert.deepEqual(recall(home, 1, "第一条").records, []);
    db.exec("DROP TRIGGER interrupt");
    assert.equal(sync(home, f.source, 1).addedRecords, 2);
  } finally {
    db.close();
  }
});

test("exact references disambiguate prose and keep links ahead of bounded task background", () => {
  const home = fresh();
  const f = fixture();
  f.note("最早的决定");
  f.work("追溯");
  for (let i = 0; i < 8; i++) f.note(`一般背景，文本包含 note:1 和 note:999，编号 ${i}`, "progress");
  sync(home, f.source, 1);
  assert.deepEqual(recall(home, 1, "note:999").records, []);
  const result = recall(home, 1, "note:1");
  assert.equal(result.truncated, true);
  assert.equal(result.records[0].ref, "note:1");
  assert.deepEqual(result.records.slice(1, 3).map(r => r.reason), ["linked", "linked"]);
  assert.equal(result.records.filter(r => r.reason === "task-context").length, 4);
});

test("M0 migration is deferred until an accepted sync and preserves initial time", () => {
  const home = fresh();
  const db = new DatabaseSync(join(home, "jianzhi.db"));
  db.exec(`DROP TABLE records_fts; DROP TABLE records; DROP TABLE events; DROP TABLE steward_cursors;
    DELETE FROM schema_migrations WHERE version=2; PRAGMA user_version=1;`);
  db.close();
  const before = status(home);
  const f = fixture();
  assert.throws(() => sync(home, f.source, 2));
  assert.equal(status(home).schemaVersion, 1);
  sync(home, f.source, 1);
  assert.equal(status(home).schemaVersion, 2);
  assert.equal(status(home).initializedAt, before.initializedAt);
});
