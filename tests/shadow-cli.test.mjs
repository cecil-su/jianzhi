import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const scope = ["--scope", "main"];
const group = ["--split", "regression"];
const context = { version: 1, agent: "fixture", session: "s", branch: "active", turn: "t1" };
const grant = ["--agent", "fixture", "--session", "s", "--branch", "active", "--turn", "t1",
  "--allow", "local.shadow", "--user-hash", createHash("sha256").update("周末").digest("hex")];
const user = { kind: "user", text: "周末" };
const injected = { kind: "injected", text: "虚构扩展片段" };
const predict = ["shadow", "predict", "case1", ...scope, ...group, ...grant];

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "jianzhi-shadow-cli-"));
  function run(args, payload) {
    const p = spawnSync(process.execPath, [cli, "--json", ...args], {
      input: payload && JSON.stringify(payload), encoding: "utf8", timeout: 10000,
      env: { ...process.env, JIANZHI_HOME: home },
    });
    if (p.error) throw p.error;
    const result = JSON.parse(p.status === 0 ? p.stdout : p.stderr);
    assert.equal(p.status, result.ok ? 0 : 1);
    return result;
  }
  assert.equal(run(["init"]).created, true);
  assert.equal(run(["remember", "周末散步", "--ref", "walk"]).sequence, 1);
  return { home, run };
}

test("shadow receipts survive restarts and reveal neither arm until an independently supplied outcome", () => {
  const { run, home } = fixture();
  const model = join(home, "echo.mjs");
  writeFileSync(model, `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    const req = JSON.parse(readFileSync(0, "utf8"));
    assert.deepEqual(req, { version: 1, model: null, prompt: "照常回答" });
    console.log(JSON.stringify({ version: 1, text: req.prompt }));
  `);
  const ask = ["ask", "照常回答", "--adapter", model];
  assert.deepEqual(run(ask), { ok: true, version: 1, text: "照常回答" });
  const before = run(["cursor"]);
  const receipt = run(predict, { ...context, parts: [injected, user, { kind: "history", text: "旧会话" }] });
  assert.deepEqual(Object.keys(receipt).sort(), ["id", "ok", "savedAt", "seal", "split"]);
  assert.equal(receipt.split, "regression");
  assert.equal(receipt.id, "case1");
  assert.doesNotMatch(JSON.stringify(receipt), /walk|周末|虚构|旧会话/);
  const show = ["shadow", "show", "case1", ...scope];
  const report = ["shadow", "report", ...scope, ...group];
  assert.deepEqual(run(show), receipt);
  assert.equal(run(report).pending, 1);
  assert.equal(run(["shadow", "report", ...scope, "--split", "independent"]).pending, 0);
  assert.deepEqual(run(ask), { ok: true, version: 1, text: "照常回答" });
  assert.deepEqual(run(["cursor"]), before);
  const score = ["shadow", "score", "case1", ...scope, "--seal", receipt.seal, "--outcome"];
  for (const args of [["silent", "--ref", "walk"], ["unknown", "--sequence", "1"],
    ["evidence", "--ref", "walk"], ["evidence", "--ref", "walk", "--sequence", "1e0"]]) {
    assert.equal(run([...score, ...args]).ok, false);
  }
  const result = run([...score, "evidence", "--ref", "walk", "--sequence", "1"]);
  assert.equal(result.predictedAt, receipt.savedAt);
  assert.equal(result.seal, receipt.seal);
  assert.equal(result.baseline.evidence.ref, "walk");
  assert.deepEqual(result.outcome, result.baseline.evidence);
  assert.equal(result.candidate, null);
  assert.deepEqual(run(show), result);
  assert.equal(run([...score, "silent"]).ok, false);
  const stats = run(report);
  assert.equal(stats.pending, 0);
  assert.equal(stats.evaluated, 1);
  assert.equal(stats.baseline.hit, 1);
  assert.equal(stats.candidate.missed, 1);
  assert.equal(run(["shadow", "report", ...scope, "--split", "independent"]).evaluated, 0);
  assert.equal(run(["shadow", "forget", "case1", ...scope]).forgotten, true);
  assert.equal(run(show).ok, false);
  assert.equal(run(report).evaluated, 0);
  assert.equal(run(predict, { ...context, parts: [user] }).ok, false);
  assert.deepEqual(run(["cursor"]), before);
});

test("shadow CLI never promotes extension text to user evidence or accepts a different branch", () => {
  const { run } = fixture();
  const parts = [injected, { kind: "derived", text: "程序推断" }, { kind: "history", text: "过往记录" }];
  assert.deepEqual(run(predict, { ...context, parts }), { ok: true, ignored: true });
  for (const payload of [
    { ...context, parts: [{ ...injected, kind: "user" }] },
    { ...context, branch: "stale", parts: [user] },
    { ...context, parts: [user], outcome: "silent" },
  ]) {
    const failed = run(predict, payload);
    assert.equal(failed.ok, false);
    assert.doesNotMatch(JSON.stringify(failed), /虚构|周末/);
  }
  assert.equal(run(["status"]).schemaVersion, 3);
  assert.deepEqual(run(["recall", "虚构"]).records, []);
});
