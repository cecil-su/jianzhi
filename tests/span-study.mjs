// After building, run node tests/span-study.mjs. No external paths, model,
// remembered user data or live product entry points are involved.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApplication } from "../dist/app.js";
import { eligible, same } from "./retrieval-study.mjs";
import { fingerprint, predict, sha } from "./shadow-fixture.mjs";
import { cases, examples } from "./support-study.mjs";
import { createSearch } from "./support-search.mjs";
import { trainReader } from "./span-reader.mjs";
import { spanSelector, splitSentences } from "./span-select.mjs";

const digests = {
  facts: "800a989d1b0a477f527cbb4e1638a2ed13c23ff59374f48453ed78e5337d4577",
  contexts: "3b1008e5a3f721207e2c0bbb2fd0b0b9a1674c4f6b568f9e7d8b1d69fcd1e67c",
  examples: "79abb46f3549125f0dca77dab2729ee44c65602df51f741eb05700cdee32e0c7",
};

function load(key) {
  const url = new URL(`./fixtures/span-${key}.json`, import.meta.url);
  const text = readFileSync(url, "utf8").replaceAll("\r\n", "\n");
  assert.equal(sha(text), digests[key]);
  return JSON.parse(text);
}

const select = spanSelector(createSearch(examples), trainReader(examples, load("examples")), examples);

function batch(additional) {
  const old = cases(false);
  const ids = new Set(old.map(item => item.sample.id));
  const queries = new Set(old.map(item => fingerprint(item.sample.query)));
  const training = new Set(Object.values(examples).flat(2).map(fingerprint));
  const original = [...load("facts"), ...load("contexts")];
  const selected = new Set(additional.length ? additional : original);
  const items = [];
  for (const scene of [...original, ...additional]) {
    assert.equal(scene.notes.length, 4);
    assert.equal(scene.questions.length, 3);
    const notes = scene.notes.map((pair, i) => {
      assert.equal(pair.length, 2);
      const text = pair.join("");
      assert.deepEqual(splitSentences({ text }).map(s => s.text), pair);
      for (const sentence of pair) assert.ok(!training.has(fingerprint(sentence)));
      return { text, ref: "n" + (i + 1), confirm: "c" + (i + 1) };
    });
    for (const [i, { query, target, answer }] of scene.questions.entries()) {
      const id = scene.id + "q" + (i + 1);
      const key = fingerprint(query);
      assert.ok(!ids.has(id) && !queries.has(key) && !training.has(key), id);
      ids.add(id);
      queries.add(key);
      if (!selected.has(scene)) continue;
      items.push({ sample: { id, query, notes }, scene: scene.id, axis: scene.axis, target, answer });
    }
  }
  return items;
}

const equal = (a, b) => a && b && same(a.evidence, b.evidence) && a.start === b.start && a.end === b.end;

function validate(prediction, passages) {
  const sentences = passages.flatMap(splitSentences);
  assert.equal(prediction.hidden.length, sentences.length);
  for (const sentence of sentences) {
    assert.equal(prediction.hidden.filter(r => equal(r.omitted, sentence)).length, 1);
  }
  for (const { omitted, pool, shortlist, choices } of [prediction.full, ...prediction.hidden]) {
    assert.ok(pool.length <= 3 && pool.every(e => passages.some(p => same(p.evidence, e))));
    assert.ok(shortlist.length <= 3 && shortlist.every(s => !equal(s, omitted)));
    for (const [arm, choice] of Object.entries(choices)) {
      if (!choice) continue;
      assert.ok(pool.some(e => same(choice.evidence, e)) && !equal(choice, omitted));
      if (arm !== "document") assert.ok(shortlist.some(s => equal(s, choice)));
      assert.ok(sentences.some(s => equal(choice, s)));
      const { answer, start, end } = choice;
      if (answer) {
        const { text } = passages.find(p => same(p.evidence, choice.evidence));
        assert.ok(Number.isInteger(answer.start) && Number.isInteger(answer.end) &&
          start <= answer.start && answer.start < answer.end && answer.end <= end &&
          text.slice(answer.start, answer.end).isWellFormed());
      }
    }
  }
}

function seal(app, root, sample, compare) {
  const receipt = predict(app, sample, "independent", root);
  const passages = eligible(app.require("mind"), receipt.home, receipt.savedAt);
  assert.equal(passages.length, sample.notes.length);
  const prediction = select(fingerprint(sample.query), passages);
  if (compare) {
    for (const { shortlist, choices } of [prediction.full, ...prediction.hidden]) {
      // Only disclose visible sentence strings. Retain the original reader
      // outputs and immutable citations for the chosen indices.
      const texts = shortlist.map(({ evidence, start, end }) =>
        passages.find(p => same(p.evidence, evidence)).text.slice(start, end));
      for (const [arm, index] of Object.entries(compare(sample.query, texts))) {
        assert.ok(!Object.hasOwn(choices, arm));
        assert.ok(index === null || (Number.isInteger(index) && index >= 0 && index < shortlist.length));
        choices[arm] = index === null ? null : shortlist[index];
      }
    }
  }
  validate(prediction, passages);
  return { receipt, prediction };
}

// Only the evaluation stage maps the labels to original citation offsets.
function grade(shadow, item, { receipt, prediction: { full, hidden } }) {
  const { sample, scene, axis, target, answer } = item;
  const { home, id, seal } = receipt;
  assert.equal(id, sample.id);
  const sequence = target?.[0];
  const outcome = target ? { sequence, ref: sample.notes[sequence - 1].ref } : "silent";
  const { outcome: truth } = shadow.score(home, { id, seal, scope: "main", outcome });
  let gold = null, masked = null;
  if (target) {
    const note = sample.notes[sequence - 1];
    gold = splitSentences({ text: note.text, evidence: truth })[target[1] - 1];
    assert.ok(gold && answer && gold.text.includes(answer), id);
    assert.equal(sample.notes.filter(n => n.text.includes(answer)).length, 1, id);
    assert.equal(note.text.indexOf(answer), note.text.lastIndexOf(answer), id);
    masked = hidden.find(r => equal(r.omitted, gold));
    assert.ok(masked);
  } else assert.equal(answer, null);

  function extract(choice) {
    if (!choice?.answer) return null;
    const note = sample.notes[choice.evidence.sequence - 1];
    return note.text.slice(choice.answer.start, choice.answer.end);
  }
  // Post-hoc length control. Remove one sentence from the same note,
  // but leave the unique supporting sentence visible. All eight omissions
  // were already frozen, so no selector is called during this diagnostic.
  const neighbour = gold && hidden.find(r => same(r.omitted.evidence, truth) && !equal(r.omitted, gold));
  if (gold) assert.ok(neighbour);
  const isolated = gold && extract(masked.omitted);
  const row = { id, scene, axis, target, answer, isolated, shortlist: full.shortlist,
    inPool: !!gold && full.pool.some(e => same(e, truth)),
    inShortlist: !!gold && full.shortlist.some(s => equal(s, gold)),
    readerOnly: !!gold && isolated === answer, methods: {} };
  for (const [arm, choice] of Object.entries(full.choices)) {
    const status = !gold ? (choice ? "unnecessary" : "silent") :
      !choice ? "missed" : equal(choice, gold) ? "hit" : "wrong";
    const value = extract(choice);
    row.methods[arm] = {
      choice, status, value, noteHit: !!gold && !!choice && same(choice.evidence, truth),
      exact: status === "hit" && value === answer, after: masked?.choices[arm] ?? null,
      retained: !!gold && !!equal(neighbour.choices[arm], gold),
    };
  }
  return row;
}

export function summarize(rows) {
  const metrics = {};
  for (const arm of Object.keys(rows[0].methods)) {
    const count = condition => rows.filter(r => condition(r.methods[arm], r)).length;
    const correct = m => m.status === "hit";
    const scenes = new Set(rows.map(r => r.scene));
    const pairs = [...scenes].filter(scene =>
      count((m, r) => r.scene === scene && correct(m)) === 2).length;
    metrics[arm] = {
      note: count(m => m.noteHit), hit: count(correct), exact: count(m => m.exact),
      wrong: count(m => m.status === "wrong"), missed: count(m => m.status === "missed"),
      unnecessary: count(m => m.status === "unnecessary"), silent: count(m => m.status === "silent"),
      removedSilent: count((m, r) => r.target && !m.after),
      paired: count(m => correct(m) && !m.after), exactPaired: count(m => m.exact && !m.after), pairs,
    };
  }
  return metrics;
}

export function compareMethods(rows, before = "sentence", after = "verified") {
  const diff = (from, to, test) => rows.filter(({ target, methods }) =>
    test(methods[to], target) && !test(methods[from], target)).map(r => r.id);
  const success = m => m.status === "hit" && !m.after;
  const error = m => m.status === "wrong" || m.status === "unnecessary";
  return {
    pairedGains: diff(before, after, success), pairedLosses: diff(after, before, success),
    newErrors: diff(before, after, error), prevented: diff(after, before, error),
    newAfterRemoval: diff(before, after, m => !!m.after),
  };
}

// These diagnostics use labels only after scoring. No new independent cases.
export function diagnostic(rows) {
  const scenes = Object.values(Object.groupBy(rows, r => r.scene));
  const result = {};
  for (const arm of Object.keys(rows[0].methods)) {
    const hits = rows.map(r => r.methods[arm]).filter(m => m.status === "hit");
    const complete = scenes.filter(group => group.every(({ target, methods }) =>
      target ? methods[arm].status === "hit" && !methods[arm].after : methods[arm].status === "silent"));
    result[arm] = {
      stableHits: hits.filter(m => m.retained).length,
      stablePaired: hits.filter(m => m.retained && !m.after).length,
      completeScenes: complete.length,
    };
  }
  return result;
}

export async function spanStudy({ additional = [], compare } = {}) {
  const items = batch(additional);
  using root = mkdtempDisposableSync(join(tmpdir(), "jianzhi-spans-"));
  const app = await startApplication();
  try {
    // Freeze every full and single-sentence omission run before grading.
    const frozen = JSON.stringify(items.map(({ sample }) => seal(app, root.path, sample, compare)));
    return JSON.parse(frozen).map((run, i) => grade(app.require("shadow"), items[i], run));
  } finally {
    await app.dispose();
  }
}

if (import.meta.main) {
  const rows = await spanStudy();
  console.log({ inPool: rows.filter(r => r.inPool).length, inShortlist: rows.filter(r => r.inShortlist).length,
    readerOnly: rows.filter(r => r.readerOnly).length });
  console.log("verified vs sentence", compareMethods(rows));
  console.table(summarize(rows));
  console.log("post-hoc checks");
  console.table(diagnostic(rows));
  for (const [axis, group] of Object.entries(Object.groupBy(rows, r => r.axis))) {
    console.log(axis);
    console.table(summarize(group));
  }
  console.table(rows.map(({ id, target, answer, isolated, methods }) => {
    const row = { id, target: target?.join(".") ?? "-", answer, isolated };
    for (const [arm, m] of Object.entries(methods)) {
      row[arm] = [m.status, m.value, m.after ? "after: " + m.after.evidence.ref : null].filter(Boolean).join(" ");
    }
    return row;
  }));
}
