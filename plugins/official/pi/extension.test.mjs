import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { fauxAssistantMessage as reply, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager }
  from "@earendil-works/pi-coding-agent";
import { startApplication } from "../../../dist/app.js";

const app = await startApplication();
after(() => app.dispose());
const extension = fileURLToPath(new URL("./extension.mjs", import.meta.url));
const route = { source: "pi", scope: "garden/main" };
const packet = home => app.require("continuity").resume(home, route).packet;
const position = home => app.require("memory").cursor(home, route);
const call = (name, args = {}) => reply(fauxToolCall("jianzhi_" + name, args));
function fresh() {
  const home = mkdtempSync(join(tmpdir(), "jianzhi-pi-"));
  app.require("storage").initialize(home);
  return home;
}

async function open(t, home, scope = route.scope, options = {}, access = "collaborate") {
  const cwd = mkdtempSync(join(tmpdir(), "jianzhi-test-"));
  const agentDir = join(cwd, "agent");
  const faux = fauxProvider({ tokensPerSecond: 100000, models: [{ id: "first" }, { id: "other" }] });
  const model = faux.getModel();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models"),
    allowModelNetwork: false, refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: 1 } });
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, additionalExtensionPaths: [extension],
    noExtensions: true, noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true,
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const manager = SessionManager.inMemory(cwd);
  const { session } = await createAgentSession({
    cwd, agentDir, modelRuntime, model, resourceLoader, settingsManager,
    noTools: "builtin", sessionManager: manager, ...options,
  });
  const errors = [];
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
    assert.deepEqual(errors, []);
  });
  assert.ok(session.getActiveToolNames().includes("jianzhi_resume"));
  const runner = session.extensionRunner;
  runner.setFlagValue("jianzhi-home", home);
  runner.setFlagValue("jianzhi-access", access);
  runner.setFlagValue("jianzhi-scope", scope);
  runner.setFlagValue("jianzhi-model", model.provider + "/" + model.id);
  await session.bindExtensions({ onError: e => errors.push(e) });
  const requests = [];
  async function prompt(input, responses = [reply("ok")], options) {
    faux.setResponses(responses.map(step => context => {
      requests.push(structuredClone(context.messages));
      return typeof step === "function" ? step(context) : step;
    }));
    await session.prompt(input, options);
    assert.equal(faux.getPendingResponseCount(), 0);
  }
  return { session, manager, requests, prompt, faux };
}

function background(messages) {
  const text = messages.filter(m => m.role === "user").map(m => typeof m.content === "string"
    ? m.content : m.content.map(c => c.text).join("")).find(s => s.includes("渐知历史资料"));
  return text && JSON.parse(text.slice(text.indexOf('{"version":1')));
}

test("two real Pi sessions share a contribution and later correction without persisting automatic context", async t => {
  const home = fresh();
  const a = await open(t, home);
  await a.prompt("安排浇水", [({ messages }) => call("contribute", {
    basis: background(messages).basis, summary: "建议周五浇水",
  }), reply("已记录")]);
  assert.equal(packet(home).previous?.summary, "建议周五浇水");
  assert.equal(packet(home).previous.session, a.manager.getSessionId());
  await a.prompt("改到周三");
  assert.doesNotMatch(JSON.stringify(a.manager.getEntries()), /jianzhi-context|pi-live-v1/);
  const b = await open(t, home);
  await b.prompt("继续", [call("resume"), call("recall", { query: "浇水" }),
    call("inspect", { ref: packet(home).records[0].ref }), reply("结束")]);
  const restored = background(b.requests[0]);
  assert.equal(restored.previous.summary, "建议周五浇水");
  assert.equal(restored.state, "review");
  assert.deepEqual(restored.records.map(r => r.body), ["改到周三", "继续"]);
  assert.equal(b.requests.filter(m => background(m)).length, 1);
  const results = b.manager.getEntries().filter(e => e.message?.role === "toolResult").map(e => e.message);
  assert.deepEqual(results.map(r => !!r.isError), [false, false, false]);
  assert.doesNotMatch(JSON.stringify(b.manager.getEntries()), /建议周五浇水|安排浇水|改到周三/);
  assert.match(JSON.stringify(b.requests[1].at(-1)), /建议周五浇水/);
  assert.match(JSON.stringify(b.requests[2].at(-1)), /安排浇水/);
  assert.match(JSON.stringify(b.requests[3].at(-1)), /改到周三/);
  assert.equal(position(home).sequence, 3);
  await b.prompt("确认周三", [({ messages }) => {
    const current = background(messages.slice(-2));
    return call("contribute", { basis: current.basis, summary: "改为周三" });
  }, reply("已更新")]);
  assert.equal(packet(home).previous.summary, "改为周三");
  assert.equal(packet(home).previous.session, b.manager.getSessionId());
});

test("untrusted and undelivered inputs cannot capture, inject, or contribute", async t => {
  const home = fresh();
  const a = await open(t, home);
  await a.prompt("原计划");
  const basis = packet(home).basis;
  await a.prompt("扩展消息", [call("contribute", { basis, summary: "伪造" }), reply("结束")], { source: "extension" });
  await a.prompt("外部请求", [call("resume"), reply("结束")], { source: "rpc" });
  assert.deepEqual(a.manager.getEntries().filter(e => e.message?.role === "toolResult")
    .map(e => e.message.isError), [true, true]);
  assert.equal(a.requests.slice(1).some(m => background(m)), false);
  assert.equal(packet(home).basis, basis);
  await a.prompt("下次讨论", [async () => {
    await a.session.steer("已取消");
    a.session.clearQueue();
    await a.session.steer("改到周一");
    return call("contribute", { basis: packet(home).basis, summary: "排队消息前的旧判断" });
  }, reply("结束")]);
  assert.deepEqual(packet(home).records.map(r => r.body), ["原计划", "下次讨论", "改到周一"]);
  assert.equal(packet(home).previous, null);
});

test("tree navigation, replacement sessions, missing scope and another scope cannot inherit a binding", async t => {
  const home = fresh();
  const a = await open(t, home);
  await a.prompt("旧分支");
  const target = a.manager.getLeafId();
  await a.prompt("只在原分支");
  await a.session.navigateTree(target);
  await a.prompt("另一条分支");
  assert.equal(background(a.requests.at(-1)), undefined);
  const b = await open(t, home, route.scope, { sessionStartEvent: { type: "session_start", reason: "fork" } });
  const c = await open(t, home, "");
  const d = await open(t, home, "garden/other");
  for (const client of [b, c, d]) {
    await client.prompt("另一个话题");
    assert.doesNotMatch(JSON.stringify(client.requests), /只在原分支/);
  }
  assert.equal(position(home).sequence, 2);
  assert.deepEqual(background(d.requests[0]).records.map(r => r.body), ["另一个话题"]);
  assert.equal(background(b.requests[0]), undefined);
  assert.equal(background(c.requests[0]), undefined);
});

test("editing a captured user message invalidates its summary; recall cannot revive hidden evidence", async t => {
  const home = fresh();
  const a = await open(t, home);
  await a.prompt("旧依据", [({ messages }) => call("contribute", {
    basis: background(messages).basis, summary: "旧推断",
  }), reply("完成")]);
  const user = a.manager.getEntries().find(e => e.message?.role === "user");
  a.manager.appendContextEdit(user.id, { content: "改写内容" });
  await a.prompt("修改后的请求");
  assert.equal(background(a.requests.at(-1)), undefined);
  assert.equal(packet(home).state, "invalidated");
  const b = await open(t, home);
  await b.prompt("继续", [call("recall", { query: "依据" }), reply("结束")]);
  assert.doesNotMatch(JSON.stringify(b.requests), /旧依据|旧推断|改写内容|修改后的请求/);
  assert.equal(background(b.requests[0]).records[0].kind, "removed");
});

test("manual Pi compaction and an interrupted run preserve delivered corrections without copying summaries", async t => {
  const home = fresh();
  const a = await open(t, home);
  await a.prompt("第一轮", [reply("一段足够长的回复".repeat(12))]);
  await a.prompt("第二轮修正");
  a.faux.setResponses([reply("遗漏修正的压缩文本"), reply("压缩的轮次前缀")]);
  await a.session.compact();
  assert.ok(a.manager.getBranch().some(e => e.type === "compaction"));
  await a.prompt("接着讨论");
  assert.deepEqual(background(a.requests.at(-1)).records.map(r => r.body), ["第一轮", "第二轮修正", "接着讨论"]);
  let aborted;
  await a.prompt("中断前修正", [() => {
    aborted = a.session.abort();
    return reply("回答未完成");
  }]);
  await aborted;
  assert.equal(a.manager.getLeafEntry().message.stopReason, "aborted");
  const b = await open(t, home);
  await b.prompt("继续");
  assert.match(JSON.stringify(b.requests), /中断前修正/);
  assert.doesNotMatch(JSON.stringify(b.requests), /遗漏修正的压缩文本|回答未完成/);
  assert.equal(position(home).sequence, 5);
});

test("explicit capture/read grants and pauses constrain even an already running session", async t => {
  const home = fresh();
  const privacy = app.require("storage").privacy;
  const disabled = await open(t, home, route.scope, {}, "");
  await disabled.prompt("没有许可");
  assert.equal(position(home), null);
  const a = await open(t, home, route.scope, {}, "capture");
  await a.prompt("只写这一句", [call("resume"), reply("结束")]);
  assert.equal(background(a.requests[0]), undefined);
  assert.equal(a.manager.getEntries().find(e => e.message?.role === "toolResult").message.isError, true);
  const b = await open(t, home, route.scope, {}, "read");
  await b.prompt("只读请求", [({ messages }) => call("contribute", {
    basis: background(messages).basis, summary: "越权贡献",
  }), reply("结束")]);
  assert.equal(packet(home).previous, null);
  assert.deepEqual(packet(home).records.map(r => r.body), ["只写这一句"]);
  assert.equal(b.manager.getEntries().find(e => e.message?.role === "toolResult").message.isError, true);
  privacy.change(home, route, "pause");
  privacy.change(home, route, "unpause");
  await a.prompt("旧绑定不可重用");
  await b.prompt("旧绑定不可查询");
  assert.equal(background(b.requests.at(-1)), undefined);
  assert.equal(position(home).sequence, 1);
  const c = await open(t, home);
  await c.prompt("新会话", [() => {
    privacy.change(home, route, "revoke");
    return call("resume");
  }, reply("结束")]);
  assert.equal(c.manager.getEntries().find(e => e.message?.role === "toolResult").message.isError, true);
  assert.doesNotMatch(JSON.stringify(c.requests.at(-1)), /只写这一句/);
});

test("model changes and credential-like inputs stop automatic and tool access", async t => {
  const home = fresh();
  const a = await open(t, home);
  await a.prompt("先记录");
  await a.session.setModel(a.faux.getModel("other"));
  await a.prompt("换模型");
  assert.equal(background(a.requests.at(-1)), undefined);
  const b = await open(t, home);
  await b.prompt("password=synthetic-secret", [call("resume"), reply("完成")]);
  assert.equal(background(b.requests[0]), undefined);
  assert.equal(b.manager.getEntries().find(e => e.message?.role === "toolResult").message.isError, true);
  assert.deepEqual(packet(home).records.map(r => r.body), ["先记录"]);
});

test("temporary overflow gives no partial basis, explicit resume works, and a stale contribution fails", async t => {
  const home = fresh();
  const a = await open(t, home);
  await a.prompt("大段资料".repeat(850), [call("resume"), () => {
    const saved = packet(home);
    app.require("memory").capture(home, route, saved.instance, {
      key: "other:1", occurredAt: new Date().toISOString(),
      entries: [{ ref: "other:1", kind: "interactive", body: "并发更新", related: [] }],
    });
    return call("contribute", { basis: saved.basis, summary: "未复核并发更新" });
  }, reply("结束")]);
  assert.equal(background(a.requests[0]), undefined);
  assert.match(JSON.stringify(a.requests[0]), /超出临时预算/);
  const results = a.manager.getEntries().filter(e => e.message?.role === "toolResult").map(e => e.message);
  assert.match(JSON.stringify(a.requests[1].at(-1)), /pi-live-v1/);
  assert.equal(results[1].isError, true);
  assert.equal(packet(home).previous, null);
});
