import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startApplication } from "../dist/app.js";
import { refine } from "./retrieval-constraints.mjs";
import { rank } from "./retrieval-rank.mjs";
import { eligible, study } from "./retrieval-study.mjs";

function select(query, ...texts) {
  return rank(query, texts.map((text, i) => ({ text, evidence: i + 1 })));
}

test("retrieval controls: separate alias expansion, scene, person and time", () => {
  const travel = select("我的通勤方式", "我上班坐班车。");
  assert.equal(travel.checked, null);
  assert.equal(travel.combined.evidence, 1);
  const room = select("家里备用灯在哪？", "办公室备用灯在书柜。", "在家把备用灯放在鞋柜。");
  assert.equal(room.ranked, null);
  assert.equal(room.combined.evidence, 2);
  assert.equal(select("我的雨衣呢？", "同事的雨衣在前台。").combined, null);
  const loan = select("今天借的工具几点还？", "上次借的工具已经还了。");
  assert.ok(loan.ranked);
  assert.equal(loan.combined, null);
  assert.equal(select("平时瑜伽几点？", "这周瑜伽下午四点。").combined, null);
  assert.equal(select("周一在哪上课？", "周五上课在楼下。").combined, null);
  assert.equal(select("把早饭翻译成英文", "我每天早饭吃面包。").combined, null);
});

test("retrieval controls: ties and oversized winners abstain regardless of order", () => {
  const short = "活动室钥匙放在门口";
  const other = "活动室钥匙放在抽屉";
  for (const texts of [[short, other], [other, short]]) {
    for (const value of Object.values(select("活动室钥匙", ...texts))) assert.equal(value, null);
  }
  const limit = short.padEnd(short.length + 4096 - Buffer.byteLength(short), "a");
  assert.equal(select("活动室钥匙", limit).combined.bytes, 4096);
  const weaker = "活动室门口";
  for (const texts of [[limit + "字", weaker], [weaker, limit + "字"]]) {
    for (const value of Object.values(select("活动室钥匙", ...texts))) assert.equal(value, null);
  }
});

test("retrieval controls: scope, confirmation, revision heads, duplicate evidence and interval", async t => {
  const from = "2026-06-01T00:00:00.000Z", until = "2026-06-02T00:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(from) });
  using root = mkdtempDisposableSync(join(tmpdir(), "jianzhi-controls-"));
  const app = await startApplication();
  try {
    const home = root.path;
    app.require("storage").initialize(home);
    const mind = app.require("mind");
    const note = (ref, text, scope = "main") => ({
      ref, text, sequence: app.require("memory").remember(home, scope, text, ref).sequence,
    });
    mind.confirm(home, "other", "other", 0, note("r", "其他范围", "other"));
    note("unverified", "未确认的原文");
    mind.confirm(home, "main", "old", 0, note("r", "待修订的原文"));
    note("r", "修订后尚未确认");
    mind.confirm(home, "main", "current", 0, note("prior", "上次确认"));
    const latest = { ...note("new", "本次确认"), interval: { from, until } };
    mind.confirm(home, "main", "current", 1, note("recent", "替代上次确认"));
    mind.confirm(home, "main", "window", 0, latest);
    mind.confirm(home, "main", "duplicate", 0, latest);
    const refs = at => eligible(mind, home, at).map(r => r.evidence.ref).sort();
    assert.deepEqual(refs(from), ["new", "recent"]);
    t.mock.timers.setTime(Date.parse(until));
    assert.deepEqual(refs(until), ["recent"]);
    assert.deepEqual(refs(from), ["new", "recent"]);
  } finally {
    await app.dispose();
  }
});

test("retrieval controls: distinguish transfer direction and requested information", () => {
  const passages = [
    { text: "我把包裹寄给了小于。", evidence: 1 },
    { text: "小杨把包裹寄给了我。", evidence: 2 },
  ];
  const incoming = refine("谁把包裹寄给我？", passages);
  assert.equal(incoming.attribute, null);
  assert.equal(incoming.direction.evidence, 2);
  assert.equal(refine("我把包裹寄给谁了？", passages).refined.evidence, 1);
  const where = [{ text: "临时车票放在背包里。", evidence: 3 }];
  const price = refine("临时车票多少钱？", where);
  assert.ok(price.direction);
  assert.equal(price.attribute, null);
  assert.equal(price.refined, null);
  const when = [{ text: "临时车票周六到期。", evidence: 4 }];
  assert.equal(refine("临时车票哪天到期？", [...where, ...when]).refined.evidence, 4);
});

test("retrieval study: paired replay of fixed groups", async () => {
  const reports = await study();
  assert.equal(Object.keys(reports).length, 7);
  for (const [group, report] of Object.entries(reports)) {
    assert.equal(report.unknown, 1);
    for (const metric of Object.values(report.metrics)) {
      const evidence = metric.hit + metric.missed + metric.wrong;
      const silent = metric.correctSilence + metric.unnecessary;
      assert.equal(evidence + silent + report.unknown, report.cases.length);
      if (group.startsWith("retrieval-")) {
        const second = ["retrieval-attributes", "retrieval-relations"].includes(group);
        assert.deepEqual([evidence, silent], second ? [10, 5] : [9, 4]);
        assert.deepEqual(report.unavailable, []);
      }
    }
  }
  const attributes = reports["retrieval-attributes"], relations = reports["retrieval-relations"];
  const unchanged = { gained: [], lost: [], wrong: [], unnecessary: [] };
  assert.deepEqual(attributes.second, { ...unchanged, prevented: ["attr03"] });
  assert.deepEqual(relations.second, { ...unchanged, prevented: ["rel08", "rel16"] });
  assert.deepEqual(attributes.metrics.refined,
    { hit: 3, missed: 5, wrong: 2, correctSilence: 3, unnecessary: 2, bytes: 333 });
  assert.deepEqual(relations.metrics.refined,
    { hit: 4, missed: 5, wrong: 1, correctSilence: 4, unnecessary: 1, bytes: 318 });
  assert.ok(attributes.cases.every(row => row.refined === row.attribute && row.combined === row.direction));
  assert.ok(relations.cases.every(row => row.refined === row.direction && row.combined === row.attribute));
  assert.deepEqual(attributes.diagnosis, {
    rejected: ["attr05", "attr07", "attr09", "attr16"], competition: ["attr02", "attr04", "attr13"],
  });
  assert.deepEqual(relations.diagnosis, {
    rejected: ["rel05", "rel15"], competition: ["rel01", "rel04", "rel09", "rel13"],
  });
  const remaining = [...attributes.errors, ...relations.errors].filter(row => row.arm === "refined");
  assert.deepEqual(remaining.map(r => r.id), ["attr06", "attr13", "attr14", "attr16", "rel03", "rel15"]);

  const daily = reports["retrieval-everyday"], boundaries = reports["retrieval-boundaries"];
  assert.deepEqual(daily.second.prevented, ["daily03"]);
  assert.deepEqual(boundaries.second.gained, ["bound04", "bound05"]);
  assert.deepEqual(daily.changes, {
    gained: ["daily02", "daily04", "daily05"], lost: [], wrong: [], unnecessary: ["daily03"],
  });
  assert.deepEqual(boundaries.changes, {
    gained: ["bound01", "bound02", "bound03", "bound06", "bound07", "bound08", "bound09"],
    lost: [], wrong: [], unnecessary: [],
  });
  assert.deepEqual(boundaries.metrics.ranked,
    { hit: 6, missed: 3, wrong: 0, correctSilence: 1, unnecessary: 3, bytes: 417 });
  for (const result of [daily, boundaries]) {
    assert.ok(result.cases.every(row => row.combined === row.checked));
    assert.equal(result.metrics.candidate.hit, 0);
  }
  assert.deepEqual(reports["shadow-independent"].changes.gained, ["commute", "caption"]);
  assert.deepEqual(reports["shadow-followup"].changes.gained, ["fern", "workbench"]);
  assert.deepEqual(reports["shadow-followup"].unavailable, ["harness", "backdrop", "court"]);
});
