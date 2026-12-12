import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";

const request = { scope: "main", model: "sim", id: "test", budget: { calls: 1, bytes: 8192, timeoutMs: 2000 } };
const proposal = {
  finding: "有线索", supporting: [0], counter: [], alternative: "样本可能重复",
  unknown: "能否复现？", resumeWhen: "取得独立观察", useful: false,
};
async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "jianzhi-think-"));
  const runtime = await startApplication();
  t.after(() => runtime.dispose());
  const storage = runtime.require("storage");
  const thinking = runtime.require("thinking");
  const focus = runtime.require("focus");
  storage.initialize(home);
  const note = (ref, text, links = [], scope = "main") =>
    runtime.require("memory").remember(home, scope, text, ref, links);
  const create = (id, kind = "question", ref = "q", sequence = 1) =>
    focus.change(home, "main", id, 0, { action: "add", spec: { kind }, origin: { ref, sequence } });
  const controller = new AbortController();
  const policy = { signal: controller.signal, permits: r => r.scope === "main" };
  const provider = { model: "sim", async investigate() { return proposal; } };
  const run = (patch = {}) => thinking.run(home, { ...request, ...patch }, provider, policy);
  const log = () => storage.research(home, destination(), "read", view => view.runs);
  return { home, storage, runtime, thinking, focus, note, create, controller, policy, provider, run, log };
}

async function question(t) {
  const f = await fixture(t);
  f.note("q", "等待能缩短吗？");
  f.create("study");
  f.note("e", "等待约六分钟", ["q"]);
  return f;
}

test("missing scope, permission, model or budget fails before invocation and migration", async t => {
  const { home, storage, run, provider, policy, log } = await question(t);
  let calls = 0;
  provider.investigate = async () => { calls++; return proposal; };
  for (const patch of [{ scope: undefined }, { scope: "other" }, { model: "wrong" }, { budget: undefined },
    { budget: { ...request.budget, calls: 0 } }, { budget: { ...request.budget, timeoutMs: 0 } },
    { budget: { ...request.budget, bytes: 8 } }, { allow: true }]) await assert.rejects(run(patch));
  policy.permits = () => false;
  await assert.rejects(run());
  assert.equal(calls, 0);
  assert.deepEqual(log(), []);
  assert.equal(storage.status(home).schemaVersion, 5);
});

test("claim is durable before invoking, concurrent callers and restarts never resend it", async t => {
  const { run, provider, log, home, policy } = await question(t);
  let calls = 0;
  let release;
  provider.investigate = async () => {
    calls++;
    return new Promise(resolve => { release = resolve; });
  };
  const pending = run();
  assert.equal(log()[0].status, "reserved");
  assert.equal(log()[0].usage.calls, null);
  const second = await startApplication();
  t.after(() => second.dispose());
  const submit = id => second.require("thinking").run(home, { ...request, id }, provider, policy);
  await assert.rejects(submit("test"), /已使用/);
  assert.equal(await submit("another"), null);
  release(proposal);
  const done = await pending;
  assert.equal(done.status, "completed");
  assert.deepEqual(done.result, proposal);
  assert.equal(await submit("later"), null);
  assert.equal(calls, 1);
  assert.deepEqual(log().map(r => r.version), [1, 2]);
});

for (const change of ["revoke", "pause-resume", "revise", "permission", "cancel", "dispose"]) {
  test(`late result cannot commit after ${change}`, async t => {
    const { provider, policy, focus, home, runtime, run, note, log, controller } = await question(t);
    let observed;
    provider.investigate = async (input, signal) => {
      if (change === "revoke") focus.revoke(home, "main", "study", 1);
      if (change === "pause-resume") {
        focus.change(home, "main", "study", 1, { action: "pause" });
        focus.change(home, "main", "study", 2, { action: "resume" });
      }
      if (change === "revise") note("e", "更正计时", ["q"]);
      if (change === "permission") policy.permits = () => false;
      if (change === "cancel") controller.abort();
      if (change === "dispose") await runtime.dispose();
      observed = signal;
      return proposal;
    };
    await assert.rejects(run(), /未采纳/);
    const last = log().at(-1);
    assert.equal(last.status, "stopped");
    assert.equal(last.result, undefined);
    assert.equal(last.reason, ["cancel", "dispose", "permission"].includes(change) ? "cancelled" : "conflict");
    if (change === "cancel") assert.equal(observed.aborted, true);
  });
}

for (const failure of ["timeout", "failed", "invalid", "budget"]) {
  test(`no automatic retry or finding on ${failure}`, async t => {
    const { run, provider, log } = await question(t);
    let calls = 0, release;
    provider.investigate = async () => {
      calls++;
      if (failure === "timeout") return new Promise(resolve => { release = resolve; });
      if (failure === "invalid") return { ...proposal, counter: [42] };
      if (failure === "budget") return { ...proposal, finding: "字".repeat(500) };
      throw new Error("private");
    };
    await assert.rejects(run({ budget: { calls: 1, bytes: 1024, timeoutMs: failure === "timeout" ? 20 : 2000 } }),
      error => !error.message.includes("private"));
    release?.(proposal);
    assert.equal(await run({ id: "next" }), null);
    assert.equal(calls, 1);
    assert.equal(log().at(-1).reason, failure);
    assert.equal(log().at(-1).result, undefined);
  });
}

test("chooses one commitment before newer questions without changing Focus, Mind or inbox", async t => {
  const { run, note, create, provider, focus, home, runtime } = await fixture(t);
  const origin = note("trial", "试验后恢复设置");
  focus.change(home, "main", "restore", 0, { action: "add", spec: {
    kind: "commitment", owner: "测试者", condition: "开启已核实", closeWhen: "核对恢复记录",
  }, origin: { ref: origin.ref, sequence: origin.sequence } });
  note("end", "试验结束，无开启回执", ["trial"]);
  const q = note("q", "工作流有什么改进空间？");
  create("work", "question", "q", q.sequence);
  note("data", "另一个问题的资料", ["q"]);
  const before = focus.show(home, "main");
  const inputs = [];
  provider.investigate = async input => { inputs.push(input); return proposal; };
  assert.equal((await run()).focusId, "restore");
  assert.deepEqual(inputs, [{ question: "试验后恢复设置", kind: "commitment", records: ["试验结束，无开启回执"] }]);
  assert.deepEqual(focus.show(home, "main"), before);
  assert.deepEqual(runtime.require("mind").history(home, destination()), []);
  assert.equal((await run({ id: "two" })).focusId, "work");
  assert.equal((await focus.inbox(home, "main")).length, 2);
});

test("unmanaged question requires linked observations; excludes other scopes and obsolete revisions", async t => {
  const { note, provider, run, storage, home } = await fixture(t);
  assert.equal(await run(), null);
  note("batch", "批量处理能缩短等待吗？");
  note("a", "逐条处理：等待 12 分钟", ["batch"]);
  note("other", "非同一主题");
  note("batch", "另一范围", [], "other");
  note("b", "不能作为依据", ["batch"], "other");
  note("obsolete", "不再相关", ["batch"]);
  note("obsolete", "移除关联");
  assert.equal(await run(), null);
  assert.equal(storage.status(home).schemaVersion, 3);
  note("b", "已改写的事实", ["batch"]);
  note("b", "批量处理：等待 6 分钟", ["batch"]);
  const inputs = [];
  provider.investigate = async input => { inputs.push(input); return proposal; };
  const result = await run();
  assert.deepEqual(inputs[0].records, ["逐条处理：等待 12 分钟", "批量处理：等待 6 分钟"]);
  assert.equal(result.origin.ref, "batch");
  assert.equal(result.evidence[1].sequence, 7);
  assert.equal(result.usage.inputBytes, Buffer.byteLength(JSON.stringify(inputs[0])));
});

for (const action of ["pause", "dismiss", "revoke", "resolve", "prediction"]) {
  test(`question-shaped origin cannot bypass ${action}`, async t => {
    const { focus, home, create, run, note } = await fixture(t);
    note("q", "可以优化吗？");
    create("study", action === "prediction" ? "prediction" : "question");
    note("a", "样本1", ["q"]);
    const { sequence } = note("b", "样本2", ["q"]);
    if (action === "revoke") focus.revoke(home, "main", "study", 1);
    else if (action === "resolve") {
      focus.change(home, "main", "study", 1, { action, evidence: { ref: "b", sequence }, quote: "样本2" });
    } else if (action !== "prediction") focus.change(home, "main", "study", 1, { action });
    assert.equal(await run(), null);
  });
}

test("defers an oversized group rather than dropping inconvenient evidence", async t => {
  const { note, run } = await question(t);
  for (let i = 0; i < 12; i++) note("sample" + i, String(i), ["q"]);
  assert.equal(await run(), null);
});

test("untrusted recommendations cannot forge authority, pass secrets or cite absent or overlapping evidence", async t => {
  const { run, provider, note, log } = await question(t);
  const bad = [{ confirmed: true }, { action: "resolve" }, { finding: "api_key=synthetic" },
    { counter: [0] }, { supporting: [] }, { supporting: [999] }];
  for (const [index, patch] of bad.entries()) {
    note("e", "新测量 " + index, ["q"]);
    provider.investigate = async () => ({ ...proposal, ...patch });
    await assert.rejects(run({ id: "case" + index }), /结果或证据/);
  }
  assert.ok(log().every(r => !r.result));
});

test("lease expiry during reservation prevents even the first call", async t => {
  const { run, policy, provider, log } = await question(t);
  let checks = 0, calls = 0;
  policy.permits = () => ++checks === 1;
  provider.investigate = async () => { calls++; return proposal; };
  await assert.rejects(run(), /许可/);
  assert.equal(calls, 0);
  assert.equal(log().at(-1).usage.calls, 0);
  policy.permits = () => true;
  await assert.rejects(run(), /已使用/);
  assert.equal((await run({ id: "fresh" })).status, "completed");
  assert.equal(calls, 1);
});

test("a shared origin can support a commitment and an independent opportunity", async t => {
  const { run, focus, create, note, home } = await fixture(t);
  note("q", "为何反复需要临时授权？");
  create("investigate", "opportunity");
  focus.change(home, "main", "restore", 0, { action: "add", spec: {
    kind: "commitment", owner: "测试者", closeWhen: "见回执",
  }, origin: { ref: "q", sequence: 1 } });
  note("record", "一条观察", ["q"]);
  assert.equal((await run()).kind, "commitment");
  assert.equal((await run({ id: "two" })).kind, "opportunity");
  assert.equal(await run({ id: "three" }), null);
  focus.revoke(home, "main", "restore", 1);
  note("fresh", "新观察", ["q"]);
  const independent = await run({ id: "four" });
  assert.equal(independent.focusId, "investigate");
  assert.equal(independent.delta.previousId, "two");
});

test("only fresh linked evidence resumes a completed run, with a separate checkpoint", async t => {
  const { run, provider, note, thinking, home } = await question(t);
  const inputs = [];
  provider.investigate = async input => {
    inputs.push(input);
    return input.records.length === 1 ? proposal : { ...proposal, counter: [1], useful: true };
  };
  const first = await run();
  assert.equal(first.communication, "silent");
  note("elsewhere", "无关");
  note("e", "等待约六分钟", ["q"]);
  assert.equal(await run({ id: "repeat" }), null);
  assert.equal(inputs.length, 1);
  note("x", "更慢", ["q"]);
  const second = await run({ id: "second" });
  assert.deepEqual(second.delta, { previousId: "test", added: [1], revised: [0], removed: 0,
    reused: false, findingChanged: false, newCounter: true });
  assert.equal(second.communication, "review");
  assert.equal(inputs[1].previous, undefined);
  note("y", "再次观察", ["q"]);
  const third = await run({ id: "third" });
  assert.equal(third.communication, "silent");
  assert.deepEqual(inputs[2].records, ["等待约六分钟", "更慢", "再次观察"]);
  const { finding, unknown, resumeWhen } = proposal;
  assert.deepEqual(inputs[2].previous, { finding, unknown, resumeWhen });
  assert.equal(third.usage.inputBytes, Buffer.byteLength(JSON.stringify(inputs[2])));
  assert.deepEqual(third.delta, { previousId: "second", added: [2], revised: [], removed: 0,
    reused: true, findingChanged: false, newCounter: false });
  const [latest, middle, initial] = thinking.history(home, "main");
  assert.equal(latest.previousFinding, proposal.finding);
  assert.equal(middle.outdated, false);
  assert.equal(initial.outdated, true);
  assert.equal(initial.run.evidence[0].sequence, 2);
  assert.deepEqual(thinking.history(home, "other"), []);
  assert.throws(() => thinking.history(home, ""));
});

test("corrections, reversions, unlinks and a model change cannot recycle old claims", async t => {
  const { run, provider, note, thinking, home } = await question(t);
  const seen = [];
  provider.investigate = async input => { seen.push(input); return proposal; };
  await run();
  note("e", "更正", ["q"]);
  const correction = await run({ id: "correct" });
  assert.deepEqual(correction.delta.revised, [0]);
  assert.equal(correction.delta.reused, false);
  note("e", "等待约六分钟", ["q"]);
  const reversal = await run({ id: "reverse" });
  assert.equal(reversal.delta.previousId, "correct");
  assert.equal(reversal.delta.reused, false);
  assert.deepEqual(thinking.history(home, "main", "correct")[0].records, ["更正"]);
  provider.model = "different";
  note("more", "新证据", ["q"]);
  const switched = await run({ id: "switch", model: "different" });
  assert.equal(switched.delta.reused, false);
  note("more", "已移出");
  const unlinked = await run({ id: "unlink", model: "different" });
  assert.equal(unlinked.delta.removed, 1);
  assert.deepEqual(seen.at(-1).records, ["等待约六分钟"]);
  assert.ok(seen.every(input => !input.previous));
});

test("mute permits quiet investigation, unmute does not replay it, revoke hides its history", async t => {
  const { run, provider, note, thinking, home, focus } = await question(t);
  note("x", "例外", ["q"]);
  focus.change(home, "main", "study", 1, { action: "mute" });
  provider.investigate = async () => ({ ...proposal, useful: true, counter: [1] });
  assert.equal((await run()).communication, "silent");
  assert.equal(thinking.history(home, "main")[0].run.result.useful, true);
  focus.change(home, "main", "study", 2, { action: "unmute" });
  assert.equal(await run({ id: "later" }), null);
  focus.revoke(home, "main", "study", 3);
  note("y", "新观察", ["q"]);
  assert.equal(await run({ id: "after" }), null);
  assert.deepEqual(thinking.history(home, "main", "test"), []);
});

test("a record shared with a revoked focus cannot be silently omitted from a comparison", async t => {
  const { run, note, create, focus, home, thinking } = await question(t);
  const other = note("another", "另一个问题");
  create("other", "opportunity", "another", other.sequence);
  note("x", "反例：共享记录", ["q", "another"]);
  const first = await run();
  assert.equal(first.focusId, "study");
  focus.revoke(home, "main", "other", 1);
  note("y", "新观察", ["q"]);
  assert.equal(await run({ id: "later" }), null);
  assert.deepEqual(thinking.history(home, "main"), []);
  note("x", "修订后不再共享", ["q"]);
  const updated = await run({ id: "updated" });
  assert.equal(updated.delta?.reused ?? false, false);
  const [report] = thinking.history(home, "main");
  assert.equal(report.previousFinding, undefined);
  assert.deepEqual(report.records, ["等待约六分钟", "新观察", "修订后不再共享"]);
});

test("a clock rollback never reveals a future conclusion or sidesteps a revocation", async t => {
  const now = Date.parse("2026-01-11T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const { run, thinking, focus, home } = await question(t);
  t.mock.timers.tick(1000);
  await run();
  t.mock.timers.setTime(now);
  assert.throws(() => thinking.history(home, "main"), /时钟/);
  await assert.rejects(run({ id: "early" }), /时钟/);
  t.mock.timers.tick(2000);
  focus.revoke(home, "main", "study", 1);
  t.mock.timers.setTime(now + 1000);
  assert.throws(() => thinking.history(home, "main"), /时钟/);
  t.mock.timers.tick(2000);
  assert.deepEqual(thinking.history(home, "main"), []);
});

test("an abstention retains a receipt and never provides a fabricated checkpoint", async t => {
  const { provider, run, thinking, note, home } = await question(t);
  provider.investigate = async () => null;
  assert.equal((await run()).status, "abstained");
  const [{ run: receipt }] = thinking.history(home, "main");
  assert.equal(receipt.result, undefined);
  assert.equal(receipt.communication, "silent");
  assert.equal(await run({ id: "idle" }), null);
  note("more", "新增记录", ["q"]);
  provider.investigate = async input => { assert.equal(input.previous, undefined); return proposal; };
  assert.equal((await run({ id: "new" })).delta, undefined);
});
