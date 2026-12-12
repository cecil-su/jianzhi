import assert from "node:assert/strict";
import { test } from "node:test";
import examples from "./fixtures/support-examples.json" with { type: "json" };
import answers from "./fixtures/span-examples.json" with { type: "json" };
import { trainReader } from "./span-reader.mjs";

const read = trainReader(examples, answers);

test("span reader: repeatable training and literal offsets on unseen control sentences", () => {
  const repeat = trainReader(examples, answers);
  for (const [question, sentence, expected] of [
    ["球衣交给谁了？", "我把球衣交给小树。", "小树"],
    ["演出几点开始？", "演出晚上九点开始。", "晚上九点"],
    ["蜡笔是什么颜色？", "那支蜡笔是粉红色的。", "粉红色"],
  ]) {
    const span = read(question, sentence);
    assert.deepEqual(span, repeat(question, sentence));
    assert.equal(sentence.slice(span.start, span.end), expected);
  }
});

test("span reader: UTF-16 offsets preserve graphemes and the exact original string", () => {
  for (const word of ["𠮷", "e\u0301", "４"]) {
    const input = "🪴「" + word + "」。";
    assert.deepEqual(read("哪个？", input), { start: 3, end: 3 + word.length });
  }
});

test("span reader: reject invalid, unbounded, multi-sentence or punctuation-only inputs", () => {
  for (const text of ["", "⚡！？", "   ", "旧记录。新记录。", "甲.乙", "甲\n乙", "\ud800", "字".repeat(257)]) {
    assert.equal(read("什么？", text), null);
  }
  for (const q of ["", "？", "\ud800", "问".repeat(513)]) assert.equal(read(q, "原文。"), null);
  const sample = { x: [["是什么？", "重复了两次，两次。"]] };
  for (const answer of ["两次", "改写"]) {
    assert.throws(() => trainReader(sample, { x: [answer] }), /唯一/);
  }
});
