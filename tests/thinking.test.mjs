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
