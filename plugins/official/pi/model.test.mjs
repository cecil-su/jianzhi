import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { serve } from "@jianzhi/sdk";
import { generate } from "./model.mjs";

test("SDK imports and isolated model selection; no real credentials or inference", async () => {
  assert.equal(typeof ModelRuntime.create, "function");
  assert.equal(typeof serve, "function");
  const model = { provider: "example", id: "demo" };
  let created = 0, called = 0, settled = 0;
  const fake = {
    async create(options) {
      assert.equal(options.allowModelNetwork, false);
      assert.equal(options.modelsPath, null);
      created++;
      return this;
    },
    getModelOfType: () => model,
    hasConfiguredAuth: () => true,
    async completeSimple(target, context, options) {
      called++;
      assert.equal(target, model);
      assert.equal(options.maxRetries, 0);
      assert.equal(context.messages.length, 1);
      assert.equal(context.messages[0].content, "你好");
      return {
        content: [{type:"thinking"}, {type:"text", text:"收到"}],
        stopReason: "stop", usage: { totalTokens: 5 },
      };
    },
    async settleCredentialWrites() { settled++; },
  };
  await assert.rejects(generate({ model: null }, fake));
  assert.equal(created, 0);
  await assert.rejects(generate({ model: { ...model, id: "other" } }, fake));
  assert.deepEqual(await generate({ model, prompt: "你好" }, fake), { text: "收到", tokens: 5 });
  assert.equal(called, 1);
  assert.equal(settled, 2);
});
