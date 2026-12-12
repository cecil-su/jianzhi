import assert from "node:assert/strict";
import { test } from "node:test";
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
