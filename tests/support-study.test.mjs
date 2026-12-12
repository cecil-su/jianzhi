import assert from "node:assert/strict";
import { test } from "node:test";
import { createSearch } from "./support-search.mjs";
import { changes, errorFreeCeiling, examples, supportStudy } from "./support-study.mjs";

const search = createSearch(examples);
const passages = texts => texts.map((text, i) => ({ text, evidence: i + 1 }));

test("support controls: categories and training pairs are fixed and distinct", () => {
  const categories = Object.values(examples);
  assert.equal(categories.length, 16);
  for (const category of categories) {
    assert.equal(category.length, 8);
    for (const pair of category) {
      assert.equal(pair.length, 2);
      assert.ok(pair.every(s => typeof s === "string" && s.trim()));
    }
  }
  for (const side of [0, 1]) assert.equal(new Set(categories.flat().map(pair => pair[side])).size, 128);
});

test("support controls: distinguish the first topical match from the requested information", () => {
  const docs = passages(["戏院周日放假。", "戏院早上九点半开门。", "戏院要收五十元。", "戏院搬去南街了。", "戏院门口有台阶。"]);
  const choice = search("戏院几点？", docs);
  assert.equal(choice.first, 1);
  assert.equal(choice.reordered, 2);
  assert.equal(choice.supported.evidence, 2);
  assert.deepEqual(choice, search("戏院几点？", docs.toReversed()));
  const insufficient = search("戏院几点？", docs.slice(0, 1));
  assert.equal(insufficient.aligned.evidence, 1);
  assert.equal(insufficient.supported, null);
});

test("support controls: no evidence, cutoff ties and byte budget", () => {
  assert.deepEqual(search("空", []), {
    first: null, reordered: null, pool: [], lexical: null, aligned: null, supported: null,
  });
  const tied = passages(Array(4).fill("同一内容"));
  assert.deepEqual(search("同一内容", tied).pool, []);
  assert.equal(search("同一内容", tied.slice(0, 2)).aligned, null);
  const max = "茶".repeat(1365) + "a";
  assert.equal(search("茶茶", passages([max])).lexical.bytes, 4096);
  const over = search("茶茶", passages([max + "茶"]));
  for (const arm of ["lexical", "aligned", "supported"]) assert.equal(over[arm], null);
});

test("support replay: the same eligible sources, bounded shortlist, no removed source in any arm", async () => {
  const reports = await supportStudy();
  assert.deepEqual(Object.keys(reports), ["regression", "paraphrase", "confusion"]);
  const { paraphrase, confusion } = reports;
  const fresh = [...paraphrase.rows, ...confusion.rows];
  assert.deepEqual(changes(fresh, "lexical", "aligned"), {
    gained: ["conf04"], lost: [], introduced: [], prevented: ["conf14"],
  });
  assert.deepEqual(changes(fresh, "aligned", "supported"), {
    gained: [], lost: ["para16", "conf04", "conf06", "conf08", "conf11", "conf18"], introduced: [],
    prevented: ["para01", "para03", "para07", "para12", "para14", "para17", "conf03", "conf07",
      "conf09", "conf10", "conf12", "conf15", "conf16"],
  });
  assert.deepEqual(fresh.filter(r => r.first !== r.reordered).map(r => r.id), ["para04"]);
  assert.deepEqual(errorFreeCeiling(fresh), ["para08", "conf01", "conf02"]);
  const coach = fresh.find(r => r.id === "conf02");
  assert.equal(coach.selected.supported, 1);
  assert.equal(coach.withheld.supported, 5);
  for (const [group, { retrieval, metrics, rows }] of Object.entries(reports)) {
    const { known, unknown, evidence, unavailable } = retrieval;
    const old = group === "regression";
    assert.deepEqual([known, unknown, evidence, unavailable], old ? [80, 7, 53, 6] : [17, 1, 11, 0]);
    assert.equal(rows.length, known);
    if (!old) {
      const { relevantFirst, answerFirst, answerInPool, answerReordered } = retrieval;
      const spoken = group === "paraphrase";
      assert.deepEqual([relevantFirst, answerFirst, answerInPool, answerReordered],
        spoken ? [17, 5, 11, 6] : [17, 7, 11, 7]);
      const totals = Object.values(metrics).map(m => [m.hit, m.wrong, m.unnecessary, m.abstained, m.paired]);
      assert.deepEqual(totals, spoken
        ? [[2, 2, 0, 9, 2], [2, 5, 4, 1, 0], [2, 5, 4, 0, 0], [1, 2, 1, 8, 1]]
        : [[3, 1, 1, 6, 3], [6, 3, 6, 4, 2], [7, 3, 5, 4, 3], [2, 1, 0, 9, 1]]);
    }
    for (const m of Object.values(metrics)) {
      assert.equal(m.hit + m.wrong + m.missed, evidence);
      assert.equal(m.unnecessary + m.correctSilence, known - evidence);
      if (!old) {
        assert.equal(m.relatedError, m.wrong + m.unnecessary);
        assert.ok(m.paired <= m.hit && m.paired <= m.abstained && m.abstained <= evidence);
      }
    }
    for (const row of rows) {
      assert.ok(row.pool.length <= 3 && new Set(row.pool).size === row.pool.length);
      if (row.reordered !== null) assert.ok(row.pool.includes(row.reordered));
      if (row.selected.supported !== null) assert.equal(row.selected.supported, row.selected.aligned);
      if (!old && row.expected !== "silent") {
        assert.equal(Object.keys(row.withheld).length, 4);
        assert.ok(!Object.values(row.withheld).includes(row.expected));
      }
    }
  }
});
