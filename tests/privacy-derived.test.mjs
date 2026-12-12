import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const route = destination();
const request = { scope: route.scope, model: "offline", budget: { calls: 1, bytes: 8192, timeoutMs: 5000 } };

async function fixture(t) {
  const runtime = await startApplication();
  t.after(() => runtime.dispose());
  const home = mkdtempSync(join(tmpdir(), "jianzhi-forget-"));
  const storage = runtime.require("storage");
  const memory = runtime.require("memory");
  const mind = runtime.require("mind");
  const focus = runtime.require("focus");
  const thinking = runtime.require("thinking");
  storage.initialize(home);
  const note = (ref, text, links = []) => {
    const { sequence } = memory.remember(home, route.scope, text, ref, links);
    return { ref, sequence };
  };
  const read = select => storage.read(home, route, null, select);
  const forget = ({ ref, sequence }) => storage.privacy.forget(home, route, ref, sequence);
  const policy = { permits: r => r.scope === route.scope, signal: runtime.signal };
  const think = id => thinking.offline(home, { ...request, id }, policy);
  const recall = (text, at, byRef) => runtime.require("retrieval").recall(home, route, text, at, byRef).records;
  return { home, storage, mind, focus, thinking, note, read, forget, policy, think, recall };
}

test("forget removes prior texts, backlinks, confirmed claims and indirect descendants across replay times", async t => {
  const { home, mind, note, read, forget, recall } = await fixture(t);
  const first = note("trial", "临时方案首版");
  const original = mind.confirm(home, "main", "plan", 0, { ...first, text: "临时方案首版" });
  const linked = note("keep", "独立线索", ["trial"]);
  const independent = mind.confirm(home, "main", "keep", 0, { ...linked, text: "独立线索" });
  const infer = (id, base) => mind.save(home, route, id, 0, {
    domain: "personal", kind: "inference", text: "依赖上轮方案",
    evidence: independent.evidence, basedOn: { id: base, version: 1 },
  });
  infer("child", "plan");
  const leaf = infer("leaf", "child");
  const last = note("trial", "临时方案更正");
  mind.confirm(home, "main", "plan", 1, { ...last, text: "临时方案更正" });
  const oldIds = read(view => view.rows.filter(r => r.ref === "trial").map(r => r.id));
  assert.equal(oldIds.length, 2);
  assert.equal(recall("临时方案首版", original.savedAt)[0].body, "临时方案首版");
  assert.equal(mind.history(home, route).length, 5);

  assert.deepEqual(forget(last), { records: 2, mind: 4, focus: 0, thinking: 0 });
  assert.deepEqual(mind.history(home, route, leaf.savedAt), [independent]);
  assert.deepEqual(mind.history(home, route), [independent]);
  assert.deepEqual(mind.personal(home, route).map(r => r.id), ["keep"]);
  assert.throws(() => mind.restore(home, route, "plan", 2, 1));
  assert.throws(() => infer("again", "child"));
  assert.deepEqual(recall("临时方案首版", original.savedAt), []);
  assert.deepEqual(recall("临时方案更正"), []);
  assert.deepEqual(recall("trial", undefined, true), []);
  assert.deepEqual(recall("独立线索").map(r => r.related), [[]]);
  read(view => {
    assert.deepEqual(view.rows.map(r => r.ref), ["keep"]);
    for (const id of oldIds) assert.throws(() => view.body(id));
  });
  assert.throws(() => note("trial", "重建旧标识"));
  assert.throws(() => note("again", "重连旧引用", ["trial"]));
});

for (const action of ["pause", "revoke"]) {
  test(`erasing progress of a ${action}d focus never revives it as an unmanaged question`, async t => {
    const { home, focus, thinking, note, forget, think, storage } = await fixture(t);
    note("other", "另一个问题能继续调查吗？");
    note("oa", "无关样本一", ["other"]);
    note("ob", "无关样本二", ["other"]);
    const origin = note("q", "批量处理能缩短等待吗？");
    const add = () => focus.change(home, "main", "study", 0, { action: "add", spec: { kind: "question" }, origin });
    add();
    note("a", "逐条处理：等待 12 分钟", ["q"]);
    note("b", "批量处理：等待 6 分钟", ["q"]);
    assert.equal((await think("first")).focusId, "study");
    const quote = "批量处理：等待 15 分钟";
    const progress = note("exception", quote, ["q"]);
    focus.change(home, "main", "study", 1, { action: "progress", evidence: progress, quote });
    const second = await think("second");
    assert.equal(second.delta.previousId, "first");
    assert.equal(second.result.counter.length, 1);
    assert.equal(thinking.history(home, "main").length, 2);
    if (action === "pause") focus.change(home, "main", "study", 2, { action });
    else focus.revoke(home, "main", "study", 2);

    assert.deepEqual(forget(progress), { records: 1, mind: 0, focus: 3, thinking: 4 });
    assert.deepEqual(focus.show(home, "main"), []);
    assert.deepEqual(thinking.history(home, "main"), []);
    assert.deepEqual(storage.focusLog(home, route, "read", view => view.history), []);
    assert.deepEqual(storage.research(home, route, "read", view => view.runs), []);
    assert.throws(add);
    // The final event survives without a body. Two older samples still link to
    // q, more recently than the samples of the only eligible question, other.
    assert.equal((await think("next")).origin.ref, "other");
    note("fresh", "新样本", ["q"]);
    assert.equal(await think("idle"), null);
  });
}

test("forgetting evidence mid-investigation removes its reservation and rejects the late result", async t => {
  const { home, storage, thinking, policy, note, forget } = await fixture(t);
  note("q", "有变化吗？");
  note("a", "样本甲", ["q"]);
  const b = note("b", "样本乙", ["q"]);
  const response = Promise.withResolvers();
  const pending = thinking.run(home, { ...request, id: "pending", model: "sim" },
    { model: "sim", investigate: () => response.promise }, policy);
  const runs = () => storage.research(home, route, "read", view => view.runs);
  assert.equal(runs()[0].status, "reserved");
  assert.deepEqual(forget(b), { records: 1, mind: 0, focus: 0, thinking: 1 });
  response.resolve({ finding: "迟到的结论", supporting: [0], counter: [1], useful: true,
    alternative: "时间不同", unknown: "是否重复？", resumeWhen: "补充样本" });
  await assert.rejects(pending);
  assert.deepEqual(runs(), []);
  assert.deepEqual(thinking.history(home, "main"), []);
});
