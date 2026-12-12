import assert from "node:assert/strict";
import { test } from "node:test";
import { contextReview } from "./context-review.mjs";
import { contextStudy } from "./context-study.mjs";

test("context regression: current revisions, two-hop support, noise and no invented links", async () => {
  const { rows, totals } = await contextStudy("regression");
  assert.deepEqual(rows.filter(r => r.direct.complete).map(r => r.id), ["direct", "replacement"]);
  assert.deepEqual(rows.filter(r => r.related.complete).map(r => r.id), ["direct", "replacement", "chain"]);
  assert.deepEqual(rows.find(r => r.id === "disconnected").related.refs, ["path"]);
  for (const m of Object.values(totals)) {
    assert.equal(m.supported, 4);
    assert.equal(m.withNoise, 1);
    assert.equal(m.unsupportedWithPacket, 1);
    assert.equal(m.limited + m.empty, 0);
  }
});

test("context independent: retrieval coverage, distractors and simulated citations are separate", async () => {
  const { rows, totals } = await contextStudy("independent");
  const review = await contextReview();
  assert.deepEqual(rows.filter(r => !r.direct.complete && r.related.complete).map(r => r.id),
    ["ctxr01", "ctxr05", "ctxr07", "ctxr10"]);
  assert.equal(rows.some(r => r.direct.complete && !r.related.complete), false);
  for (const [arm, complete, noise, records, bytes] of [["direct", 3, 13, 26, 9065], ["related", 7, 18, 43, 14259]]) {
    const m = totals[arm];
    assert.equal(m.supported, 8);
    assert.equal(m.complete, complete);
    assert.equal(m.withNoise, 12);
    assert.equal(m.records + m.unsupportedRecords, records);
    assert.equal(rows.reduce((n, r) => n + r[arm].noise.length, 0), noise);
    assert.equal(m.bytes, bytes);
    assert.equal(m.unsupportedWithPacket, 4);
    assert.equal(m.empty + m.limited, 0);
    for (const [i, r] of rows.entries()) {
      const result = review[i][arm];
      assert.equal(r.id, review[i].id);
      assert.equal(r[arm].bytes, result.bytes);
      assert.ok(result.refs.every(ref => r[arm].refs.includes(ref)));
      assert.equal(result.pass, !r.needed.length || r[arm].complete);
    }
  }
  const incomplete = review.find(r => r.id === "ctxr02");
  assert.equal(incomplete.related.status, "supported");
  assert.equal(incomplete.related.pass, false);
  assert.deepEqual(incomplete.needed.filter(ref => !incomplete.related.refs.includes(ref)), ["list"]);
});
