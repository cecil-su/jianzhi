import assert from "node:assert/strict";
import { test } from "node:test";
import { indexFrames, roleSelector } from "./role-select.mjs";
import { examples } from "./support-study.mjs";
import { diagnostic, summarize } from "./span-study.mjs";
import { barriers, comparison, roleStudy, sensitivity } from "./role-study.mjs";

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

test("role replay: paired abstention, verified controls and post-hoc checks", async () => {
  const rows = await roleStudy();
  const axes = Object.groupBy(rows, r => r.axis);
  assert.deepEqual(Object.keys(axes).sort(), ["action", "condition", "direction", "object"]);
  for (const group of Object.values(axes)) {
    const scenes = Object.values(Object.groupBy(group, r => r.scene));
    assert.equal(scenes.length, 4);
    for (const scene of scenes) {
      const supported = scene.filter(r => r.target);
      assert.equal(scene.length, 3);
      assert.equal(supported.length, 2);
      assert.notDeepEqual(supported[0].target, supported[1].target);
      assert.notEqual(supported[0].answer, supported[1].answer);
    }
    for (const m of Object.values(summarize(group))) {
      assert.equal(m.hit + m.missed + m.wrong, 8);
      assert.equal(m.unnecessary + m.silent, 4);
      assert.ok(m.exactPaired <= m.paired && m.paired <= m.hit && m.hit <= m.note);
    }
  }
  assert.deepEqual(barriers(rows), {
    supported: 32, inPool: 29, inShortlist: 24, aboveFloor: 6, sameType: 30,
    coveredUnbound: 0, coveredBound: 0, readerOnly: 9, exactAvailable: 7,
  });
  const { sentence, verified, raw, typed, unbound, roles } = summarize(rows);
  assert.deepEqual([sentence, verified, raw, typed, unbound, roles].map(m =>
    [m.hit, m.paired, m.wrong, m.unnecessary, m.removedSilent, m.exact]), [
    [6, 5, 11, 11, 18, 0], [5, 4, 8, 6, 22, 1], [3, 1, 0, 2, 29, 0],
    [3, 1, 0, 1, 30, 0], [0, 0, 0, 0, 32, 0], [0, 0, 0, 0, 32, 0],
  ]);
  assert.ok(Object.values(diagnostic(rows)).every(m => m.completeScenes === 0));
  const changes = comparison(rows, "verified", "raw");
  assert.equal(changes.improved, false);
  assert.deepEqual(changes.newErrors, ["evt05q1"]);
  assert.deepEqual(changes.newAfterRemoval, ["evt05q2", "evt08q1"]);
  assert.equal(changes.prevented.length, 13);
  assert.equal(comparison(rows, "raw", "roles").improved, false);
  const subset = sensitivity(rows);
  assert.equal(subset.length, 42);
  const check = summarize(subset);
  assert.deepEqual([check.verified.paired, check.raw.paired, check.roles.paired], [4, 1, 0]);
});
