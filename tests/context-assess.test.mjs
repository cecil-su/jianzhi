import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";
import { sha } from "./shadow-fixture.mjs";

const app = await startApplication();
after(() => app.dispose());
const storage = app.require("storage");
const route = destination();
const host = { agent: "offline", session: "test", branch: "main", turn: "one" };
const question = "夏令营几点出发，在哪里集合？";
const envelope = { ...host, version: 1, parts: [
  { kind: "injected", text: "夏令营九点在公园集合" }, { kind: "user", text: question },
] };
const grant = { ...host, scope: "main", userHash: sha(question), allow: "local.assess",
  term: "夏令营", model: "simulation", bytes: 4096, timeoutMs: 2000 };
const insufficient = { status: "insufficient", quotes: [] };

function fixture(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "jianzhi-assess-"));
  t.after(() => dir.remove());
  const home = dir.path;
  storage.initialize(home);
  const note = (ref, text, links = []) => app.require("memory").remember(home, "main", text, ref, links);
  note("plan", "夏令营八点出发。");
  note("place", "集合地点在西门。", ["plan"]);
  const controller = new AbortController();
  const policy = { signal: controller.signal, permits: request => request.model === "simulation" };
  const run = (assess, patch = {}, input = envelope) => app.require("retrieval").assess(
    home, { ...grant, ...patch }, input, { model: grant.model, assess }, policy);
  return { home, run, note, policy, controller };
}

test("assessment binds quotes to original revisions, keeps conflicting evidence and writes nothing", async t => {
  const { home, run, note } = fixture(t);
  const before = storage.cursor(home, route);
  let input;
  const result = await run(async packet => {
    input = packet;
    return { status: "supported", quotes: packet.records.map(({ text }, index) => ({ index, quote: text })) };
  });
  assert.equal(input.question, question);
  assert.doesNotMatch(JSON.stringify(input), /公园|九点|local.assess|userHash/);
  assert.deepEqual(input.records.map(r => r.text).sort(), ["夏令营八点出发。", "集合地点在西门。"].sort());
  assert.deepEqual(result, { status: "supported", calls: 1, bytes: Buffer.byteLength(JSON.stringify(input)),
    quotes: input.records.map(r => ({ evidence: r.evidence, quote: r.text })) });
  assert.equal((await run(async () => insufficient)).status, "insufficient");
  assert.deepEqual(storage.cursor(home, route), before);
  assert.equal(storage.status(home).schemaVersion, 3);

  note("other", "集合地点在南门。", ["plan"]);
  const conflict = await run(async ({ records }) => ({ status: "conflict",
    quotes: ["西门", "南门"].map(quote => ({ index: records.findIndex(r => r.text.includes(quote)), quote })) }));
  assert.equal(conflict.status, "conflict");
  assert.deepEqual(conflict.quotes.map(q => q.evidence.sequence), [2, 3]);
});

test("assessment requires an independent grant, authentic input and sufficient context before calling", async t => {
  const { run, policy } = fixture(t);
  let calls = 0;
  const assess = async () => { calls++; return insufficient; };
  for (const patch of [{ allow: "local.context" }, { model: "other" }, { timeoutMs: 0 },
    { branch: "other" }, { term: "公园" }]) await assert.rejects(run(assess, patch));
  await assert.rejects(run(assess, {}, { ...envelope, allow: grant.allow }));
  const ignored = await run(assess, {}, { ...envelope, parts: [envelope.parts[0]] });
  assert.deepEqual(ignored, { ignored: true });
  assert.deepEqual(await run(assess, { bytes: 1 }), { status: "limited", calls: 0, bytes: 0 });
  assert.deepEqual(await run(assess, { term: "几点" }), { status: "empty", calls: 0, bytes: 0 });
  policy.permits = () => false;
  await assert.rejects(run(assess));
  assert.equal(calls, 0);
});

test("assessment rejects invented quotes, contradictory statuses and provider-selected provenance", async t => {
  const { run } = fixture(t);
  let valid;
  await run(async ({ records }) => {
    valid = { index: records.findIndex(r => r.text.includes("夏令营")), quote: "夏令营" };
    return { status: "supported", quotes: [valid] };
  });
  for (const quotes of [[], [valid, valid], [{ ...valid, index: 42 }], [{ ...valid, quote: "" }],
    [{ ...valid, quote: "八点在西门" }], [{ ...valid, evidence: { ref: "fake" } }]]) {
    await assert.rejects(run(async () => ({ status: "supported", quotes })));
  }
  for (const status of ["conflict", "insufficient"]) {
    await assert.rejects(run(async () => ({ status, quotes: [valid] })));
  }
  await assert.rejects(run(async () => ({ ...insufficient, action: "remember" })));
});

test("assessment ends the read transaction before calling and discards late judgments", async t => {
  for (const effect of ["edit", "forget", "revoke", "withdraw", "abort"]) {
    const { home, run, note, policy, controller } = fixture(t);
    let changed = false;
    await assert.rejects(run(async ({ records }) => {
      if (effect === "edit") note("place", "现在改在北门。", ["plan"]);
      if (effect === "forget") storage.privacy.forget(home, route, "place", 2);
      if (effect === "revoke") storage.privacy.revoke(home, route);
      if (effect === "withdraw") policy.permits = () => false;
      if (effect === "abort") controller.abort();
      changed = true;
      return { status: "supported", quotes: [{ index: records.findIndex(r => r.text.includes("西门")), quote: "西门" }] };
    }));
    assert.equal(changed, true, effect);
  }
});

test("assessment aborts on timeout without retrying or exposing provider errors", async t => {
  const { run } = fixture(t);
  let calls = 0, signal;
  await assert.rejects(run(async (_, current) => {
    calls++;
    signal = current;
    await delay(100);
    return insufficient;
  }, { timeoutMs: 20 }));
  assert.equal(signal.aborted, true);
  assert.equal(calls, 1);
  await assert.rejects(run(async () => { throw new Error("private-text"); }), e => !e.message.includes("private-text"));
});

test("a policy cannot redirect delivery while authorizing the original provider", async t => {
  const { home, policy } = fixture(t);
  let sent = false;
  const provider = { model: grant.model, assess: async () => { sent = true; return insufficient; } };
  policy.permits = () => {
    provider.assess = async () => { sent = true; return insufficient; };
    return true;
  };
  const run = () => app.require("retrieval").assess(home, grant, envelope, provider, policy);
  await assert.rejects(run());
  assert.equal(sent, false);
  policy.permits = () => { throw new Error("private-policy"); };
  await assert.rejects(run(), e => !e.message.includes("private-policy"));
  assert.equal(sent, false);
});

test("assess keeps the sealed packet separate from provider mutation and checks later confirmations", async t => {
  const { home, run } = fixture(t);
  await assert.rejects(run(async packet => {
    packet.records[0].text = "伪造的证据";
    return { status: "supported", quotes: [{ index: 0, quote: "伪造" }] };
  }));
  await assert.rejects(run(async () => {
    app.require("mind").confirm(home, "main", "start", 0,
      { text: "夏令营八点出发。", ref: "plan", sequence: 1 });
    return insufficient;
  }));
});
