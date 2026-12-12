import assert from "node:assert/strict";
import { test } from "node:test";
import answers from "./fixtures/span-examples.json" with { type: "json" };
import { trainReader } from "./span-reader.mjs";
import { spanSelector, splitSentences } from "./span-select.mjs";
import { spanStudy, summarize } from "./span-study.mjs";
import { createSearch } from "./support-search.mjs";
import { examples } from "./support-study.mjs";

const select = spanSelector(createSearch(examples), trainReader(examples, answers), examples);
const notes = [
  "我把球衣交给小树。小叶把球衣交给我。",
  "🪴俱乐部活动在南门。今天我把球帽交给小北。",
  "展馆八点开门。展馆门票二十元。",
  "展馆的车位费五元。展馆九点开始讲解。",
].map((text, i) => ({ text, evidence: { ref: "n" + i } }));

test("span controls: original offsets, reversed roles, different objects, same note", () => {
  for (const [question, index, number, value] of [
    ["我把球衣交给谁？", 0, 0, "小树"], ["谁把球衣交给我？", 0, 1, "小叶"],
    ["我把球帽交给谁？", 1, 1, "小北"], ["展馆几点开门？", 2, 0, "八点"],
    ["展馆门票多少钱？", 2, 1, "二十元"],
  ]) {
    const { full, hidden } = select(question, notes);
    const choice = full.choices.verified;
    const expected = splitSentences(notes[index])[number];
    assert.equal(choice.evidence, expected.evidence);
    assert.deepEqual([choice.start, choice.end], [expected.start, expected.end]);
    assert.equal(notes[index].text.slice(choice.answer.start, choice.answer.end), value);
    assert.deepEqual(select(question, notes.toReversed()).full.choices.verified, choice);
    assert.equal(hidden.length, 8);
    for (const { omitted, choices } of hidden) {
      for (const picked of Object.values(choices)) {
        assert.ok(!picked || picked.evidence !== omitted.evidence || picked.start !== omitted.start);
      }
    }
  }
});

test("span controls: an omitted sentence cannot vote for the answer, its neighbour remains", () => {
  const { hidden } = select("展馆门票多少钱？", notes);
  assert.equal(hidden[4].choices.verified.start, notes[2].text.indexOf("展馆门票"));
  assert.equal(hidden[5].choices.verified, null);
  const { document, verified } = select("展馆几点闭馆？", notes).full.choices;
  assert.ok(document);
  assert.equal(verified, null);
});

test("span controls: reject ties, empty pools and oversized original notes", () => {
  const text = "我把球衣交给小树。";
  for (const passages of [[], [{ text, evidence: {} }, { text, evidence: {} }],
    [{ text: text + "纸".repeat(1400), evidence: {} }]]) {
    const { choices } = select("我把球衣交给谁？", passages).full;
    assert.ok(Object.values(choices).every(c => c === null));
  }
});

test("span replay: scene, citation, sentence and extractive answer are evaluated separately", async () => {
  const rows = await spanStudy();
  const scenes = Object.groupBy(rows, row => row.scene);
  assert.equal(Object.keys(scenes).length, 16);
  let shared = 0;
  for (const scene of Object.values(scenes)) {
    const targets = scene.filter(row => row.target).map(row => row.target);
    assert.equal(scene.length, 3);
    assert.equal(targets.length, 2);
    assert.notDeepEqual(...targets);
    if (targets[0][0] === targets[1][0]) shared++;
  }
  assert.equal(shared, 8);
  const groups = Object.groupBy(rows, row => row.axis);
  assert.deepEqual(Object.keys(groups).sort(), ["action", "condition", "direction", "object"]);
  for (const group of Object.values(groups)) {
    assert.equal(group.length, 12);
    for (const m of Object.values(summarize(group))) {
      assert.equal(m.hit + m.wrong + m.missed, 8);
      assert.equal(m.silent + m.unnecessary, 4);
      assert.ok(m.exactPaired <= m.exact && m.exact <= m.hit && m.hit <= m.note);
      assert.ok(m.pairs * 2 <= m.hit && m.paired <= m.hit && m.paired <= m.removedSilent);
    }
  }
});
