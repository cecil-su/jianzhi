import assert from "node:assert/strict";
import { test } from "node:test";
import { indexFrames, roleSelector } from "./role-select.mjs";
import { examples } from "./support-study.mjs";

const query = ["从西港到东港的车票多少钱？", "费用", "车票", null, null, "西港", "东港"];
const outward = ["从西港到东港的车票十二元。", "费用", "车票", null, null, "西港", "东港"];
const reverse = ["从东港到西港的车票九元。", "费用", "车票", null, null, "东港", "西港"];

test("role controls: reject invalid, invented and duplicate fields", () => {
  for (const bad of [query.slice(1), query.with(1, "票价"), query.with(2, ""),
    query.with(2, "西票"), query.with(4, false)]) {
    assert.throws(() => indexFrames([bad]));
  }
  assert.throws(() => indexFrames([query, query]));
  assert.equal(indexFrames([query])("买票"), undefined);
});

test("role controls: direction changes support, including a sole remaining reverse trip", () => {
  const choose = roleSelector(examples, indexFrames([query]), indexFrames([outward, reverse]));
  assert.equal(choose(query[0], [outward[0], reverse[0]]).roles, 0);
  assert.equal(choose(query[0], [reverse[0], outward[0]]).roles, 1);
  const only = choose(query[0], [reverse[0]]);
  assert.deepEqual(only, { raw: 0, typed: 0, unbound: 0, roles: null });
  for (const texts of [[], [outward[0], outward[0]]]) {
    assert.ok(Object.values(choose(query[0], texts)).every(x => x === null));
  }
});

test("role controls: no missing fields, unknown types or facts borrowed across sentences", () => {
  const q = ["旺季游船北线几点开航？", "时刻", "游船北线", "开航", "旺季", null, null];
  const ok = ["旺季游船北线八点开航。", ...q.slice(1)];
  const options = [
    ["淡季游船北线八点开航。", "时刻", "游船北线", "开航", "淡季", null, null],
    ["旺季游船北线八点检票。", "时刻", "游船北线", "检票", "旺季", null, null],
    ["旺季游船南线八点开航。", "时刻", "游船南线", "开航", "旺季", null, null],
  ];
  const run = (question, rows) => roleSelector(examples, indexFrames(question), indexFrames(rows));
  const visible = options.map(row => row[0]);
  assert.equal(run([q], options)(q[0], visible).roles, null);
  assert.equal(run([q], [ok])(q[0], [ok[0]]).roles, 0);
  for (const [qs, ss] of [[[], [ok]], [[q], []], [[q], [ok.with(1, "日期")]],
    [[q.with(1, "其他")], [ok.with(1, "其他")]]]) {
    assert.deepEqual(run(qs, ss)(q[0], [ok[0]]), { raw: 0, typed: null, unbound: null, roles: null });
  }
  const missing = run([q], [ok.with(3, null)])(q[0], [ok[0]]);
  assert.deepEqual(missing, { raw: 0, typed: 0, unbound: null, roles: null });
});
