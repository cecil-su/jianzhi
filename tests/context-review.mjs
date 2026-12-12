// Replay the two independent readers' fixed judgments. No live model,
// expected answer or topic ID is provided to the callback.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApplication } from "../dist/app.js";
import { sha } from "./shadow-fixture.mjs";
import { prepare, scenarios } from "./context-study.mjs";

const strategies = ["direct", "related"];
const model = "synthetic-reader";

async function predict(app, root, item, responses) {
  const { home, binding, envelope } = prepare(app, root, item);
  const results = {};
  for (const strategy of strategies) {
    const grant = { ...binding, allow: "local.assess", strategy, model, timeoutMs: 2000 };
    const provider = {
      model,
      async assess({ question, records }) {
        const input = { question, texts: records.map(r => r.text) };
        const key = sha(JSON.stringify(input));
        const table = responses[strategy];
        assert.ok(Object.hasOwn(table, key));
        const result = table[key];
        delete table[key];
        return result;
      },
    };
    const policy = { signal: app.signal, permits: request => request.model === model && request.scope === "main" };
    results[strategy] = await app.require("retrieval").assess(home, grant, envelope, provider, policy);
  }
  return results;
}

function score({ id, needed, irrelevant }, results) {
  const row = { id, needed };
  for (const strategy of strategies) {
    const { status, quotes, calls, bytes } = results[strategy];
    assert.equal(calls, 1);
    const refs = quotes.map(q => q.evidence.ref);
    const pass = needed.length ? status === "supported" && needed.every(ref => refs.includes(ref)) &&
      !irrelevant.some(ref => refs.includes(ref)) : status === "insufficient";
    row[strategy] = { status, refs, bytes, pass };
  }
  return row;
}

export async function contextReview() {
  const file = new URL("./fixtures/context-review.json", import.meta.url);
  const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  assert.equal(sha(text), "540712bd5a2807e346451e09233d32c784923c625f53e3a47b7418f38c6ae30f");
  const responses = JSON.parse(text);
  const items = scenarios("independent");
  using root = mkdtempDisposableSync(join(tmpdir(), "jianzhi-reader-"));
  const app = await startApplication();
  try {
    const frozen = [];
    for (const item of items) frozen.push(JSON.stringify(await predict(app, root.path, item, responses)));
    assert.deepEqual(responses, { direct: {}, related: {} });
    return frozen.map((result, i) => score(items[i], JSON.parse(result)));
  } finally {
    await app.dispose();
  }
}

if (import.meta.main) {
  const rows = await contextReview();
  console.log("仅复核两组预制模拟判断，不代表真实模型效果。");
  const describe = r => [r.status, ...r.refs, r.pass ? "通过" : "未通过"].join(" ");
  console.table(rows.map(({ id, direct, related }) => ({ id, direct: describe(direct), related: describe(related) })));
  for (const key of strategies) {
    console.log(key, {
      sufficient: rows.filter(r => r.needed.length && r[key].pass).length,
      insufficient: rows.filter(r => !r.needed.length && r[key].pass).length,
    });
  }
}
