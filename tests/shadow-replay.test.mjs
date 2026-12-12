import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fingerprint, predict, sha } from "./shadow-fixture.mjs";
import { fallback } from "./shadow-overlap.mjs";
import { startApplication } from "../dist/app.js";

const app = await startApplication();
after(() => app.dispose());
const samples = split => readFileSync(new URL(`./fixtures/shadow-${split}.json`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const regression = JSON.parse(samples("regression"));

function replay(t, split, cases) {
  // Commit every prediction before revealing the first expected outcome.
  const sealed = cases.map(({ outcome: _hidden, ...sample }) => predict(app, sample, split));
  const totals = {};
  let known = 0;
  for (const [i, { home, id, seal }] of sealed.entries()) {
    const service = app.require("shadow");
    assert.equal(service.report(home, "main", split).pending, 1);
    const outcome = cases[i].outcome;
    const result = service.score(home, { id, scope: "main", seal, outcome });
    assert.equal(result.seal, seal);
    const report = service.report(home, "main", split);
    assert.equal(report.pending, 0);
    assert.equal(report.unknown, Number(outcome === "unknown"));
    known += report.evaluated;
    for (const arm of ["baseline", "candidate"]) {
      totals[arm] ??= {};
      for (const [key, n] of Object.entries(report[arm])) {
        totals[arm][key] = (totals[arm][key] ?? 0) + n;
      }
    }
  }
  for (const m of Object.values(totals)) {
    assert.equal(m.hit + m.wrong + m.missed + m.unnecessary + m.correctSilence, known);
  }
  t.diagnostic(JSON.stringify({ split, known, unknown: cases.length - known, ...totals }));
  return totals;
}

test("paired replay regression", t => {
  const { baseline, candidate } = replay(t, "regression", regression);
  assert.deepEqual([baseline.hit, baseline.wrong, baseline.unnecessary], [2, 1, 2]);
  assert.deepEqual([candidate.hit, candidate.missed, candidate.correctSilence], [2, 1, 3]);
});

test("paired replay independent, sealed separately before evaluation", t => {
  const file = samples("independent");
  assert.equal(sha(file), "c03e28c3c3f79fa0b8810f374421728497c88868fd8f6c59df3ecc4f7b4db534");
  const independent = JSON.parse(file);
  const both = [...regression, ...independent];
  assert.equal(new Set(both.map(c => c.id)).size, both.length);
  assert.equal(new Set(both.map(c => fingerprint(c.query))).size, both.length);
  const { baseline, candidate } = replay(t, "independent", independent);
  const frozen = { hit: 1, missed: 4, wrong: 0, unnecessary: 0, correctSilence: 2, bytes: 39 };
  assert.deepEqual(baseline, frozen);
  assert.deepEqual(candidate, frozen);
});

test("separate follow-up on fresh synthetic questions with a test-only partial match fallback", t => {
  const file = samples("followup");
  assert.equal(sha(file), "71a47e0cf071af992d2eafd0153ed80fe8bcd15e4b054907b4f8d96702831275");
  const cases = JSON.parse(file);
  const all = [...regression, ...JSON.parse(samples("independent")), ...cases];
  assert.equal(new Set(all.map(c => fingerprint(c.query))).size, all.length);
  const batch = cases.map(({ outcome: _hidden, ...sample }) => {
    const receipt = predict(app, sample, "independent");
    const proposed = fallback(app.require("storage"), receipt.home, sample.query);
    return { ...receipt, proposed };
  });
  // The trial arm is outside the production protocol. Record only its ref,
  // sequence and size alongside the original receipt in an isolated file.
  const record = join(mkdtempSync(join(tmpdir(), "jianzhi-experiment-")), "sealed.json");
  const serialized = JSON.stringify(batch);
  const digest = sha(serialized);
  writeFileSync(record, serialized, { flag: "wx", mode: 0o600 });
  const sealed = readFileSync(record, "utf8");
  assert.equal(sha(sealed), digest);
  const totals = {};
  const differences = [];
  for (const [i, { id, home, seal, proposed }] of JSON.parse(sealed).entries()) {
    const outcome = cases[i].outcome;
    const result = app.require("shadow").score(home, { id, scope: "main", seal, outcome });
    if (outcome === "unknown") continue;
    const baseline = result.baseline;
    const choices = { baseline, extended: baseline ?? proposed };
    for (const [arm, choice] of Object.entries(choices)) {
      const m = totals[arm] ??= { hit: 0, wrong: 0, missed: 0, unnecessary: 0, correctSilence: 0, bytes: 0 };
      m.bytes += choice?.bytes ?? 0;
      const status = outcome === "silent" ? (choice ? "unnecessary" : "correctSilence") :
        !choice ? "missed" : choice.evidence.ref === outcome.ref &&
          choice.evidence.sequence === outcome.sequence ? "hit" : "wrong";
      m[status]++;
      if (arm === "extended" && !baseline && choice) differences.push({ id, status });
    }
  }
  assert.equal(cases.length, 12);
  assert.equal(cases.filter(c => c.outcome === "silent").length, 4);
  assert.equal(cases.filter(c => c.outcome === "unknown").length, 1);
  t.diagnostic(JSON.stringify({ split: "followup", ...totals, differences }));
  assert.deepEqual(totals.baseline, { hit: 0, wrong: 0, missed: 7, unnecessary: 0, correctSilence: 4, bytes: 0 });
  assert.deepEqual(totals.extended, { hit: 0, wrong: 1, missed: 6, unnecessary: 1, correctSilence: 3, bytes: 183 });
});
