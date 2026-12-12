import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "jianzhi-privacy-"));

function invoke(home, ...args) {
  const p = spawnSync(process.execPath, [cli, "--json", ...args], {
    encoding: "utf8", env: { ...process.env, JIANZHI_HOME: home }, timeout: 10000,
  });
  if (p.error) throw p.error;
  return p;
}

function run(home, ...args) {
  const p = invoke(home, ...args);
  const data = JSON.parse(p.status === 0 ? p.stdout : p.stderr);
  assert.equal(p.status, data.ok ? 0 : 1);
  return data;
}

test("privacy requires an explicit stream, revocation and exact purge confirmation", () => {
  const home = join(root, "撤权");
  const stream = ["--source", "local", "--scope", "main"];
  assert.equal(run(home, "init").created, true);
  run(home, "remember", "退出样本", "--ref", "sample");
  run(home, "remember", "保留样本", "--ref", "sample", "--scope", "other");
  for (const [key, value] of [["--source", "local"], ["--scope", "main"]]) {
    assert.equal(invoke(home, "privacy", "revoke", key, value).status, 1);
  }
  const purge = confirm => run(home, "privacy", "purge", ...stream, "--confirm", confirm);
  assert.equal(purge("main").ok, false);
  assert.equal(run(home, "recall", "退出样本").records.length, 1);
  assert.equal(run(home, "privacy", "revoke", ...stream).revoked, true);
  assert.equal(run(home, "recall", "退出样本").ok, false);
  assert.equal(run(home, "remember", "不可写入").ok, false);
  assert.equal(purge("other").ok, false);
  assert.equal(purge("main").records, 1);
  assert.equal(run(home, "remember", "仍不可写入").ok, false);
  assert.equal(run(home, "recall", "保留样本", "--scope", "other").records.length, 1);
});

test("forget verifies the latest sequence and restore applies exclusions to an older backup", () => {
  const home = join(root, "主库");
  const file = join(root, "历史快照.db");
  const target = join(root, "恢复副本");
  const forget = sequence => run(home, "privacy", "forget", "--source", "local", "--scope", "main",
    "--ref", "sample", "--sequence", sequence);
  run(home, "init");
  run(home, "remember", "待遗忘首版", "--ref", "sample");
  run(home, "remember", "待遗忘修订", "--ref", "sample");
  run(home, "mind", "confirm", "claim", "待遗忘修订", "--ref", "sample", "--sequence", "2", "--expected", "0");
  run(home, "remember", "独立保留", "--ref", "kept");
  assert.equal(run(home, "backup", "relative.db").ok, false);
  assert.match(run(home, "backup", file).digest, /^[a-f0-9]{64}$/);
  const bytes = readFileSync(file);
  assert.equal(run(home, "backup", file).ok, false);
  for (const sequence of ["1", "2e0", "2.0"]) assert.equal(forget(sequence).ok, false);
  const counts = forget("2");
  assert.deepEqual([counts.records, counts.mind, counts.focus, counts.thinking], [2, 1, 0, 0]);
  assert.doesNotMatch(JSON.stringify(counts), /待遗忘/);
  run(home, "remember", "快照之后", "--ref", "later");
  assert.equal(run(home, "restore", file, "--to", home).ok, false);
  assert.equal(run(home, "restore", file, "--to", target).restored, true);
  assert.equal(run(home, "restore", file, "--to", target).ok, false);
  assert.deepEqual(readFileSync(file), bytes);
  assert.equal(run(home, "recall", "快照之后").records.length, 1);
  assert.deepEqual(run(target, "recall", "快照之后").records, []);
  assert.equal(run(target, "recall", "独立保留").records.length, 1);
  assert.deepEqual(run(target, "recall", "待遗忘").records, []);
  assert.deepEqual(run(target, "mind", "show", "claim").items, []);
  assert.equal(run(target, "remember", "不可重新登记", "--ref", "sample").ok, false);
});
