import assert from "node:assert/strict";
import { test } from "node:test";
import { offline } from "@jianzhi/thinking";

const trial = ["逐条处理：等待 12 分钟", "批量处理：等待 6 分钟", "批量处理：等待 15 分钟"];
function inspect(records, question = "批量处理能缩短等待吗？", kind = "question") {
  return offline.investigate({ records, question, kind }, new AbortController().signal);
}

test("offline comparison cites the original observations and flags a counterexample despite a lower median", async () => {
  const first = await inspect(trial.slice(0, 2));
  assert.equal(first.useful, false);
  assert.deepEqual(first.counter, []);
  const second = await inspect(trial);
  assert.match(second.finding, /10\.5分钟/);
  assert.deepEqual(second.supporting, [0, 1]);
  assert.deepEqual(second.counter, [2]);
  assert.equal(second.useful, true);
});

test("higher-is-better comparisons use the other group's median, not input order; a tie is not an increase", async () => {
  const result = await inspect(["B:正确率 89%", "A:正确率 90%", "A:正确率 88%", "B:正确率 89.5%"], "B能提高正确率吗？");
  assert.deepEqual(result.supporting, [1, 2, 3]);
  assert.deepEqual(result.counter, [0]);
  assert.match(result.finding, /89\.25%/);
});

test("mixed evidence stays tentative and commitments never become numeric conclusions", async () => {
  for (const extra of ["批量处理：等待 6 秒", "其他：等待 2 分钟", "逐条处理：耗时 1 分钟", "待复查"]) {
    const result = await inspect([...trial, extra]);
    assert.equal(result.useful, false);
    assert.doesNotMatch(result.finding, /中位数/);
  }
  const result = await inspect([...trial, "反例：没有收到回执"], undefined, "commitment");
  assert.deepEqual(result.counter, [3]);
  assert.match(result.unknown, /回执/);
  assert.equal(result.useful, false);
  assert.equal(await inspect([]), null);
});

test("a decimal tie at the midpoint of two observations does not count as an improvement", async () => {
  const result = await inspect(["A:等待 0.1 秒", "A:等待 0.2 秒", "B:等待 0.15 秒"], "B能减少等待吗？");
  assert.deepEqual(result.counter, [2]);
  assert.match(result.finding, /0\.15秒/);
});
