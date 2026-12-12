// Run after building with node tests/role-study.mjs. "typed", "unbound"
// and "roles" use simulated annotations. Only "raw" is a new automatic arm.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sha } from "./shadow-fixture.mjs";
import { examples } from "./support-study.mjs";
import { compareMethods, diagnostic, spanStudy, summarize } from "./span-study.mjs";
import { indexFrames, roleSelector } from "./role-select.mjs";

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

export async function roleStudy() {
  const additional = [...read("events"), ...read("routes")];
  const questions = annotations("questions", additional.flatMap(s => s.questions.map(q => q.query)));
  const statements = annotations("statements", additional.flatMap(s => s.notes.flat()));
  return spanStudy({ additional, compare: roleSelector(examples, questions, statements) });
}

export function comparison(rows, before, after) {
  const metrics = summarize(rows);
  const diff = compareMethods(rows, before, after);
  const improved = metrics[after].paired > metrics[before].paired &&
    metrics[after].hit >= metrics[before].hit && !diff.newErrors.length;
  return { before, after, improved, ...diff };
}

if (import.meta.main) {
  const rows = await roleStudy();
  console.log({ inPool: rows.filter(r => r.inPool).length, inShortlist: rows.filter(r => r.inShortlist).length,
    readerOnly: rows.filter(r => r.readerOnly).length });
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
  for (const { id, methods } of rows) {
    console.log(id, ...Object.entries(methods).map(([arm, m]) =>
      arm + "=" + m.status + (m.after ? "+after" : "")));
  }
}
