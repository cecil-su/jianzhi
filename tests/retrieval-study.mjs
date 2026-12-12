// Deliberately restricted to repository fixtures. No user home, model or
// arbitrary input path. Run from a built checkout with node tests/retrieval-study.mjs.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { destination } from "@jianzhi/protocol";
import { startApplication } from "../dist/app.js";
import { fingerprint, predict, sha } from "./shadow-fixture.mjs";
import { refine } from "./retrieval-constraints.mjs";
import { rank } from "./retrieval-rank.mjs";

const files = {
  "shadow-regression": "010185a1057353121d4932332c0880b1edfd64a12721f296e55ceaddc93ce1f9",
  "shadow-independent": "c03e28c3c3f79fa0b8810f374421728497c88868fd8f6c59df3ecc4f7b4db534",
  "shadow-followup": "71a47e0cf071af992d2eafd0153ed80fe8bcd15e4b054907b4f8d96702831275",
  "retrieval-everyday": "d183a14d432567ba7f97bd361c5e01b60d1358a5163272c5cd9e1744d7b86620",
  "retrieval-boundaries": "4bbda7624e47d783e1563809ead8366065cd1628a3f7ff8fbeeb4cb22ff2d0b8",
};
const second = {
  "retrieval-attributes": "a916dd9659f7e15b1e9cc3ef47a9c1cf5317ccf467678c268a3bb3cbafbad3f5",
  "retrieval-relations": "31a4d50c34c1bd612275fb1304f123a132797bb2e7e4a392c6d8807edfd3dbe0",
};

export function fixtures(development) {
  const ids = new Set(), queries = new Set();
  const batch = [];
  for (const [group, digest] of Object.entries(development ? files : { ...files, ...second })) {
    const fresh = Object.hasOwn(second, group);
    const file = new URL(`./fixtures/${group}.json`, import.meta.url);
    const data = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    assert.equal(sha(data), digest, group);
    for (const { id, notes, query, outcome } of JSON.parse(data)) {
      const key = fingerprint(query);
      assert.ok(!ids.has(id) && !queries.has(key), "Duplicate case ID or normalized question");
      ids.add(id);
      queries.add(key);
      batch.push({ group, split: fresh ? "independent" : "regression", sample: { id, notes, query }, outcome });
    }
  }
  return batch;
}

// The separate read is safe for this isolated, single-writer simulation.
// Reuse the public as-of review for source revisions and half-open intervals.
export function eligible(mind, home, at) {
  const unique = new Map();
  for (const r of mind.personal(home, destination(), at)) {
    if (r.kind !== "observation" || r.basedOn || r.text !== r.quote) continue;
    assert.equal(r.evidence.source, "local");
    assert.equal(r.evidence.scope, "main");
    unique.set(r.evidence.eventKey, { evidence: r.evidence, text: r.quote });
  }
  return [...unique.values()];
}

function simulate(app, root, sample, split) {
  const receipt = predict(app, sample, split, root);
  const passages = eligible(app.require("mind"), receipt.home, receipt.savedAt);
  const query = fingerprint(sample.query);
  const proposals = { ...rank(query, passages), ...refine(query, passages) };
  return { receipt, proposals, available: passages.map(p => p.evidence) };
}

export function same(a, b) {
  return a.eventKey === b.eventKey && a.ref === b.ref && a.sequence === b.sequence &&
    a.instance === b.instance && a.source === b.source && a.scope === b.scope;
}

export function grade(choice, truth) {
  if (truth === "unknown") return "unknown";
  if (truth === "silent") return choice ? "unnecessary" : "correctSilence";
  if (!choice) return "missed";
  return same(choice.evidence, truth) ? "hit" : "wrong";
}

function compare(rows, before, after) {
  const changed = (status, arm, other) => rows.filter(r =>
    r[arm] === status && r[other] !== status).map(r => r.id);
  return {
    gained: changed("hit", after, before),
    lost: changed("hit", before, after),
    wrong: changed("wrong", after, before),
    unnecessary: changed("unnecessary", after, before),
  };
}

function evaluate(shadow, batch, frozen) {
  const results = {};
  for (const [i, { receipt, proposals, available }] of JSON.parse(frozen).entries()) {
    const { home, id, seal } = receipt;
    const { group, outcome, sample } = batch[i];
    assert.equal(id, sample.id);
    const result = shadow.score(home, { scope: "main", id, seal, outcome });
    const report = results[group] ??= { unknown: 0, unavailable: [], metrics: {}, cases: [], errors: [] };
    if (outcome === "unknown") report.unknown++;
    if (typeof outcome === "object" && !available.some(e => same(e, result.outcome))) {
      report.unavailable.push(id);
    }
    const row = { id };
    const choices = { baseline: result.baseline, candidate: result.candidate, ...proposals };
    for (const [arm, choice] of Object.entries(choices)) {
      if (choice) {
        assert.ok(choice.bytes > 0 && choice.bytes <= 4096);
        if (arm !== "baseline") assert.ok(available.some(e => same(e, choice.evidence)), id);
      }
      const m = report.metrics[arm] ??= { hit: 0, missed: 0, wrong: 0, correctSilence: 0, unnecessary: 0, bytes: 0 };
      const status = grade(choice, result.outcome);
      row[arm] = status;
      if (status === "unknown") continue;
      if (status === "wrong" || status === "unnecessary") {
        const { ref, sequence } = choice.evidence;
        report.errors.push({ id, arm, ref, sequence, expected: outcome.ref ?? "silent" });
      }
      m[status]++;
      m.bytes += choice?.bytes ?? 0;
    }
    report.cases.push(row);
  }
  for (const result of Object.values(results)) {
    result.changes = compare(result.cases, "candidate", "combined");
    result.second = compare(result.cases, "combined", "refined");
    result.second.prevented = result.cases.filter(r =>
      (r.combined === "unnecessary" || r.combined === "wrong") &&
      r.refined !== "wrong" && r.refined !== "unnecessary").map(r => r.id);
  }
  return results;
}

// Post-hoc diagnostic only. Once all original grades are final, remove
// distractors from failures whose target was eligible. Never mix this
// answer-informed probe into the paired scores.
function diagnose(batch, results) {
  for (const [group, report] of Object.entries(results)) {
    const rejected = [], competition = [];
    const cases = new Map(report.cases.map(row => [row.id, row]));
    for (const { group: key, sample, outcome } of batch) {
      if (key !== group || typeof outcome !== "object" || report.unavailable.includes(sample.id)) continue;
      const note = sample.notes[outcome.sequence - 1];
      assert.equal(note.ref, outcome.ref);
      const alone = refine(fingerprint(sample.query), [{ text: note.text, evidence: outcome }]).refined;
      if (cases.get(sample.id).refined === "hit") assert.ok(alone);
      else (alone ? competition : rejected).push(sample.id);
    }
    report.diagnosis = { rejected, competition };
  }
}

export async function study({ development = false } = {}) {
  const batch = fixtures(development);
  const app = await startApplication();
  using root = mkdtempDisposableSync(join(tmpdir(), "jianzhi-study-"));
  try {
    // Supply no labels to either selector. Immutable serialization fixes all
    // arms for every group before the first call to score().
    const frozen = JSON.stringify(batch.map(({ sample, split }) => simulate(app, root.path, sample, split)));
    const results = evaluate(app.require("shadow"), batch, frozen);
    diagnose(batch, results);
    return results;
  } finally {
    await app.dispose();
  }
}

if (import.meta.main) {
  for (const [group, result] of Object.entries(await study())) {
    console.log(group, { unknown: result.unknown, unavailable: result.unavailable });
    console.table(result.metrics);
    console.table(result.cases);
    console.log("combined vs candidate", result.changes);
    console.log("refined vs combined", result.second);
    console.log("post-hoc, eligible target alone", result.diagnosis);
    if (result.errors.length) console.table(result.errors);
  }
}
