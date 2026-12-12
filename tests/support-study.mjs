// Run after building with node tests/support-study.mjs. Only fixed synthetic
// inputs are accepted. There is no path to a configured user home or a model.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApplication } from "../dist/app.js";
import { fingerprint, predict, sha } from "./shadow-fixture.mjs";
import { eligible, fixtures, grade, same } from "./retrieval-study.mjs";
import { refine } from "./retrieval-constraints.mjs";
import { createSearch } from "./support-search.mjs";

const digests = {
  examples: "1b6589b0bb9fd57647e7933392c557c7ea1c619923bb948f8c2ba468a8b5f2aa",
  paraphrase: "fd303d1d617e3491e5c611adefbd76f4e5103b4fa06dc001d5c8f6f7a58ab25f",
  confusion: "2507783416703c69a1c1b4b8e2b76d401ac79c01474de75da5a1573fde03d69e",
};

function read(group) {
  const file = new URL(`./fixtures/support-${group}.json`, import.meta.url);
  const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  assert.equal(sha(text), digests[group], group);
  return JSON.parse(text);
}

export const examples = read("examples");
const search = createSearch(examples);

export function cases(regressionOnly) {
  const batch = fixtures(false).map(({ sample, outcome }) => ({ group: "regression", sample, outcome }));
  const ids = new Set(batch.map(r => r.sample.id));
  const queries = new Set(batch.map(r => fingerprint(r.sample.query)));
  const training = new Set(Object.values(examples).flat(2).map(fingerprint));
  if (!regressionOnly) {
    for (const group of ["paraphrase", "confusion"]) {
      for (const { id, notes, query, outcome, related } of read(group)) {
        assert.ok(!ids.has(id) && !queries.has(fingerprint(query)), "Repeated ID or question");
        ids.add(id);
        queries.add(fingerprint(query));
        assert.ok([query, ...notes.map(n => n.text)].every(t => !training.has(fingerprint(t))), id);
        batch.push({ group, sample: { id, notes, query }, outcome, related });
      }
    }
  }
  return batch;
}

// The only inputs to both selectors are the verified user question and the
// same as-of personal observations. No answers or relatedness annotations.
function select(query, passages) {
  const { first, reordered, pool, lexical, aligned, supported } = search(query, passages);
  const previous = refine(query, passages).refined;
  const choices = { previous, lexical, aligned, supported };
  const available = passages.map(p => p.evidence);
  for (const source of pool) assert.ok(available.some(e => same(e, source)));
  for (const [arm, choice] of Object.entries(choices)) {
    if (!choice) continue;
    const source = passages.find(p => same(p.evidence, choice.evidence));
    assert.ok(source && choice.bytes === Buffer.byteLength(source.text) && choice.bytes <= 4096);
    if (arm !== "previous") assert.ok(pool.some(e => same(e, choice.evidence)));
  }
  return { available, first, reordered, pool, choices };
}

function seal(app, root, sample, split) {
  const receipt = predict(app, sample, split, root);
  const passages = eligible(app.require("mind"), receipt.home, receipt.savedAt);
  const query = fingerprint(sample.query);
  // Mask EVERY passage in turn, independent of its reference or label.
  // This is a search sensitivity check, not a database mutation.
  const masked = {};
  if (split === "independent") {
    for (const omit of passages) {
      const { choices } = select(query, passages.filter(p => p !== omit));
      masked[omit.evidence.sequence] = Object.fromEntries(Object.entries(choices)
        .map(([arm, choice]) => [arm, choice?.evidence.sequence ?? null]));
    }
  }
  return { receipt, ...select(query, passages), masked };
}

function validate(item, available, truth) {
  const { related, sample } = item;
  assert.equal(sample.notes.length, 5);
  assert.deepEqual(available.map(e => e.sequence).sort(), [1, 2, 3, 4, 5]);
  assert.ok(Array.isArray(related) && new Set(related).size === related.length &&
    related.every(n => available.some(e => e.sequence === n)), sample.id);
  if (truth === "unknown") return;
  assert.ok(related.length && related.length < 5, sample.id);
  if (truth !== "silent") {
    assert.ok(available.some(e => same(e, truth)));
    assert.ok(related.includes(truth.sequence) && related.length >= 2, sample.id);
  }
}

function score(shadow, batch, frozen) {
  const results = {};
  for (const [i, prediction] of JSON.parse(frozen).entries()) {
    const { receipt, available, first, reordered, pool, choices, masked } = prediction;
    const { home, id, seal } = receipt;
    const item = batch[i];
    const { group, sample, outcome, related } = item;
    assert.equal(id, sample.id);
    const { outcome: truth } = shadow.score(home, { id, scope: "main", seal, outcome });
    if (group !== "regression") validate(item, available, truth);
    const result = results[group] ??= {
      retrieval: { known: 0, unknown: 0, evidence: 0, unavailable: 0, relevantFirst: related ? 0 : null,
        answerFirst: 0, answerInPool: 0, answerReordered: 0 }, metrics: {}, rows: [],
    };
    const r = result.retrieval;
    if (truth === "unknown") {
      r.unknown++;
      continue;
    }
    r.known++;
    if (related && first && related.includes(first.sequence)) r.relevantFirst++;
    const found = typeof truth === "object" && pool.some(e => same(e, truth));
    if (typeof truth === "object") {
      r.evidence++;
      if (!available.some(e => same(e, truth))) r.unavailable++;
      if (first && same(first, truth)) r.answerFirst++;
      if (found) r.answerInPool++;
      if (reordered && same(reordered, truth)) r.answerReordered++;
    }
    const withheld = related && typeof truth === "object" ? masked[truth.sequence] : null;
    const row = {
      id, withheld, match: choices.aligned?.match ?? null, expected: truth.sequence ?? "silent",
      first: first?.sequence ?? null, pool: pool.map(e => e.sequence),
      reordered: reordered?.sequence ?? null, found, selected: {},
    };
    for (const [arm, choice] of Object.entries(choices)) {
      const m = result.metrics[arm] ??= { hit: 0, missed: 0, wrong: 0, correctSilence: 0, unnecessary: 0,
        relatedError: related ? 0 : null, abstained: related ? 0 : null, paired: related ? 0 : null, bytes: 0 };
      const status = grade(choice, truth);
      m[status]++;
      if (withheld && withheld[arm] === null) {
        m.abstained++;
        if (status === "hit") m.paired++;
      }
      m.bytes += choice?.bytes ?? 0;
      if (related && (status === "wrong" || status === "unnecessary") &&
          related.includes(choice.evidence.sequence)) m.relatedError++;
      row[arm] = status;
      row.selected[arm] = choice?.evidence.sequence ?? null;
    }
    result.rows.push(row);
  }
  return results;
}

export function changes(rows, before, after) {
  const changed = (from, to, statuses) => rows.filter(r =>
    !statuses.includes(r[from]) && statuses.includes(r[to])).map(r => r.id);
  const errors = ["wrong", "unnecessary"];
  return {
    gained: changed(before, after, ["hit"]), lost: changed(after, before, ["hit"]),
    introduced: changed(before, after, errors), prevented: changed(after, before, errors),
  };
}

// Post-hoc ceiling for a single monotone threshold, keeping the ranking and
// choices fixed. This uses outcomes; it must never provide a score to search.
export function errorFreeCeiling(rows) {
  const errors = rows.filter(row => row.aligned === "wrong" || row.aligned === "unnecessary");
  const largestError = Math.max(-Infinity, ...errors.map(row => row.match));
  return rows.filter(row => row.aligned === "hit" && row.match > largestError).map(row => row.id);
}

export async function supportStudy({ regressionOnly = false } = {}) {
  const batch = cases(regressionOnly);
  using root = mkdtempDisposableSync(join(tmpdir(), "jianzhi-support-"));
  const app = await startApplication();
  try {
    const frozen = JSON.stringify(batch.map(({ sample, group }) =>
      seal(app, root.path, sample, group === "regression" ? "regression" : "independent")));
    return score(app.require("shadow"), batch, frozen);
  } finally {
    await app.dispose();
  }
}

if (import.meta.main) {
  const reports = await supportStudy();
  for (const [group, { retrieval, metrics, rows }] of Object.entries(reports)) {
    console.log(group, retrieval);
    console.table(metrics);
    if (group === "regression") continue;
    const ids = columns => Object.values(columns).map(n => n ?? "-").join("/");
    console.table(rows.map(({ selected, withheld, match, ...row }) => ({
      ...row, match: match?.toFixed(4) ?? "-", selected: ids(selected), withheld: withheld && ids(withheld),
    })));
    console.log("aligned vs lexical", changes(rows, "lexical", "aligned"));
    console.log("supported vs aligned", changes(rows, "aligned", "supported"));
  }
  const fresh = [...reports.paraphrase.rows, ...reports.confusion.rows];
  console.log("post-hoc, maximum retained hits with no wrong or unnecessary choices", errorFreeCeiling(fresh));
}
