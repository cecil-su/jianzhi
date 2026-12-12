// Run after building with node tests/role-study.mjs. "typed", "unbound"
// and "roles" use simulated annotations. Only "raw" is a new automatic arm.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sha } from "./shadow-fixture.mjs";
import { examples } from "./support-study.mjs";
import { compareMethods, diagnostic, spanStudy, summarize } from "./span-study.mjs";
import { covers, indexFrames, minimumCoverage, roleSelector, scoreTerms } from "./role-select.mjs";

const digests = {
  events: "9c5c83236be8b5b122ae246218915c89ecc1a665444bbb4605fd67861ecf2de2",
  routes: "f9af3ae73773d23c417c3c758c6424f47ead24e44f075c7c8010bb1c158c1943",
  questions: "02f04896fbfe3affabdba82e318da434d6d2d3acdcf37394950c3c8a72db51d9",
  statements: "4189b66a6a26553de71c0539dc1d824ca69b48d940ae04448ac3c88476dc97c6",
};

function read(key) {
  const url = new URL(`./fixtures/roles-${key}.json`, import.meta.url);
  const text = readFileSync(url, "utf8").replaceAll("\r\n", "\n");
  assert.equal(sha(text), digests[key], key);
  return JSON.parse(text);
}

function annotations(key, texts) {
  const rows = read(key);
  assert.deepEqual(rows.map(row => row[0]), [...new Set(texts)].sort((a, b) => sha(a).localeCompare(sha(b))));
  return indexFrames(rows);
}

function inputs() {
  const additional = [...read("events"), ...read("routes")];
  const questions = annotations("questions", additional.flatMap(s => s.questions.map(q => q.query)));
  const statements = annotations("statements", additional.flatMap(s => s.notes.flat()));
  return { additional, questions, statements };
}

export async function roleStudy() {
  const { additional, questions, statements } = inputs();
  return spanStudy({ additional, compare: roleSelector(examples, questions, statements) });
}

export function comparison(rows, before, after) {
  const metrics = summarize(rows);
  const diff = compareMethods(rows, before, after);
  const improved = metrics[after].paired > metrics[before].paired &&
    metrics[after].hit >= metrics[before].hit && !diff.newErrors.length;
  return { before, after, improved, ...diff };
}

// Post-hoc checks on the gold pairs only, never used to choose evidence.
// Separately test the effect of the lexical floor and the fragment check.
export function barriers(rows) {
  const { additional, questions, statements } = inputs();
  const score = scoreTerms(examples);
  const result = { supported: 0, inPool: 0, inShortlist: 0, aboveFloor: 0,
    sameType: 0, coveredUnbound: 0, coveredBound: 0, readerOnly: 0, exactAvailable: 0 };
  for (const scene of additional) {
    for (const [i, { query, target }] of scene.questions.entries()) {
      if (!target) continue;
      const row = rows.find(r => r.id === scene.id + "q" + (i + 1));
      const gold = scene.notes[target[0] - 1][target[1] - 1];
      const q = questions(query);
      const s = statements(gold);
      result.supported++;
      if (row.readerOnly) result.readerOnly++;
      if (row.inPool) result.inPool++;
      if (q.kind !== "其他" && q.kind === s.kind) result.sameType++;
      if (covers(q.roles, s.roles, false)) result.coveredUnbound++;
      if (covers(q.roles, s.roles, true)) result.coveredBound++;
      const texts = row.shortlist.map(({ evidence, start, end }) =>
        scene.notes[evidence.sequence - 1].join("").slice(start, end));
      assert.equal(texts.includes(gold), row.inShortlist);
      if (row.inShortlist) {
        result.inShortlist++;
        if (score(query, texts)[texts.indexOf(gold)].score >= minimumCoverage) result.aboveFloor++;
        if (row.readerOnly) result.exactAvailable++;
      }
    }
  }
  return result;
}

// Independent review flagged the designated answer in route05 and
// route08. Remove entire scenes so the paired denominators stay intact.
export const sensitivity = rows => rows.filter(r => !["route05", "route08"].includes(r.scene));

if (import.meta.main) {
  const rows = await roleStudy();
  console.log("事后核查，原文分数与片段覆盖分别统计", barriers(rows));
  console.log("预制模拟标注仅用于 typed、unbound、roles");
  console.table(summarize(rows));
  console.table(diagnostic(rows));
  for (const [a, b] of [["verified", "raw"], ["raw", "roles"], ["typed", "roles"], ["unbound", "roles"]]) {
    console.log(comparison(rows, a, b));
  }
  for (const [axis, group] of Object.entries(Object.groupBy(rows, r => r.axis))) {
    console.log(axis);
    console.table(summarize(group));
    console.table(diagnostic(group));
  }
  console.log("事后核查，排除两组预设依据有争议的场景");
  console.table(summarize(sensitivity(rows)));
  for (const { id, methods } of rows) {
    console.log(id, ...Object.entries(methods).map(([arm, m]) =>
      arm + "=" + m.status + (m.after ? "+after" : "")));
  }
}
