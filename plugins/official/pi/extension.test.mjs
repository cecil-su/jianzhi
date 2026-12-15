import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { fauxAssistantMessage as reply, fauxProvider, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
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

async function open(t, home, scope = route.scope, options = {}, access = "collaborate", flags = {}) {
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
  for (const [key, value] of Object.entries(flags)) runner.setFlagValue("jianzhi-" + key, value);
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

const dialogue = { record: "dialogue" };
const sampleTool = (name, text) => ({
  name, label: name, description: "测试结果", parameters: Type.Object({ note: Type.String() }),
  async execute() {
    if (!text) throw new Error("工具失败细节");
    return { content: [fauxText(text)], details: { private: "内部详情" } };
  },
});
const invoke = name => fauxToolCall(name, { note: "调用参数" });

test("opt-in dialogue captures only the final answer and explicitly named successful results", async t => {
  const home = fresh();
  const customTools = [sampleTool("batch", "实测271毫秒"), sampleTool("other", "未授权结果"),
    sampleTool("failed"), sampleTool("large", "长".repeat(1400)), sampleTool("secret", "password=synthetic-secret")];
  const a = await open(t, home, route.scope, { customTools }, "collaborate",
    { ...dialogue, tools: "batch,failed,large,secret" });
  await a.prompt("核对候选", [
    reply([fauxText("正在检查"), ...customTools.map(tool => invoke(tool.name))], { stopReason: "toolUse" }),
    reply([fauxThinking("非公开推理"), fauxText("建议晴川"), fauxText("尚未批准")]),
  ]);
  const { records } = packet(home);
  assert.deepEqual(records.map(r => [r.kind, r.body]), [
    ["interactive", "核对候选"], ["tool:batch", "实测271毫秒"], ["assistant", "建议晴川\n尚未批准"],
  ]);
  const [user, tool, answer] = records;
  assert.deepEqual(tool.related, [user.ref]);
  assert.deepEqual(answer.related, [user.ref, tool.ref]);
  assert.equal(tool.sequence, answer.sequence);
  assert.equal(position(home).sequence, 2);
  const returned = app.require("retrieval").recall(home, route, "核对候选");
  assert.deepEqual(new Set(returned.records.map(r => r.ref)), new Set(records.map(r => r.ref)));
  const b = await open(t, home, route.scope, {}, "read");
  await b.prompt("继续");
  assert.deepEqual(background(b.requests[0]).records, records);
  assert.doesNotMatch(JSON.stringify(b.requests), /调用参数|内部详情|正在检查|非公开推理|未授权结果|工具失败细节|synthetic-secret/);
  assert.equal(position(home).sequence, 2);
});

test("dialogue respects capture-only and untrusted input, and never records partial replies", async t => {
  const home = fresh();
  const a = await open(t, home, route.scope, { customTools: [sampleTool("batch", "工具正文")] }, "capture", dialogue);
  await a.prompt("普通提问", [reply(invoke("batch")), reply("最终答复")]);
  await a.prompt("外部调用", [reply("不应记录")], { source: "rpc" });
  await a.prompt("超限", [reply("长".repeat(5500))]);
  await a.prompt("含凭据", [reply("ＡＰＩ＿ＫＥＹ＝synthetic-secret")]);
  await a.prompt("截断", [reply("未完成", { stopReason: "length" })]);
  let aborted;
  await a.prompt("中断", [() => { aborted = a.session.abort(); return reply("不完整"); }]);
  await aborted;
  assert.equal(a.requests.some(messages => background(messages)), false);
  assert.deepEqual(packet(home).records.map(r => r.body), ["普通提问", "最终答复", "超限", "含凭据", "截断", "中断"]);
});

test("contribution uses the delivered basis; editing an input retires the entire captured exchange", async t => {
  const home = fresh();
  const a = await open(t, home, route.scope, { customTools: [sampleTool("batch", "旧测量")] }, "collaborate",
    { ...dialogue, tools: "batch" });
  let basis;
  await a.prompt("旧输入", [({ messages }) => {
    basis = background(messages).basis;
    return reply(invoke("batch"));
  }, () => call("contribute", { basis, summary: "旧理解" }), reply("旧答案")]);
  const before = packet(home);
  assert.equal(before.previous.summary, "旧理解");
  assert.deepEqual(before.records.map(r => r.body), ["旧测量", "旧答案"]);
  const user = a.manager.getEntries().find(e => e.message?.role === "user");
  a.manager.appendContextEdit(user.id, { content: "替代内容" });
  await a.prompt("不再记录");
  const after = packet(home);
  assert.equal(after.state, "invalidated");
  assert.deepEqual(after.records.map(r => r.kind), ["removed", "removed", "removed"]);
  assert.doesNotMatch(JSON.stringify(after), /旧输入|旧测量|旧理解|旧答案|替代内容/);
});

test("queued follow-ups keep their own replies; editing a result invalidates only its dependent answer", async t => {
  const home = fresh();
  const a = await open(t, home, route.scope, { customTools: [sampleTool("batch", "证据一")] }, "capture",
    { ...dialogue, tools: "batch" });
  await a.prompt("问题一", [reply(invoke("batch")), async () => {
    await a.session.followUp("问题二");
    return reply("回答一");
  }, reply("回答二")]);
  const records = packet(home).records;
  const get = body => records.find(r => r.body === body);
  assert.equal(records.length, 5);
  assert.deepEqual(get("回答一").related, [get("问题一").ref, get("证据一").ref]);
  assert.deepEqual(get("回答二").related, [get("问题二").ref]);
  const result = a.manager.getEntries().find(e => e.message?.role === "toolResult");
  a.manager.appendContextEdit(result.id, null);
  await a.prompt("不再记录");
  const visible = packet(home).records.filter(r => r.kind !== "removed");
  assert.deepEqual(visible.map(r => r.body), ["问题一", "问题二", "回答二"]);
});

test("invalid or conflicting recording flags fail closed; a paused session cannot store its late reply", async t => {
  const home = fresh();
  for (const [access, flags] of [["read", dialogue], ["capture", { tools: "batch" }],
    ["collaborate", { ...dialogue, tools: "*" }], ["collaborate", { ...dialogue, tools: "jianzhi_resume" }]]) {
    const a = await open(t, home, route.scope, {}, access, flags);
    await a.prompt("未绑定");
  }
  assert.equal(position(home), null);
  const a = await open(t, home, route.scope, {}, "collaborate", dialogue);
  await a.prompt("仅此输入", [() => {
    const privacy = app.require("storage").privacy;
    privacy.change(home, route, "pause");
    privacy.change(home, route, "unpause");
    return reply("迟到的回答");
  }]);
  assert.deepEqual(packet(home).records.map(r => r.body), ["仅此输入"]);
});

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

const ordinary = () => reply(invoke("ordinary"));
const queryResult = (messages, name) => messages.findLast(m =>
  m.role === "toolResult" && m.toolName === "jianzhi_" + name);
const resultText = (messages, name) => queryResult(messages, name).content[0].text;

test("fresh Pi sessions keep automatic and explicit evidence through ordinary tools, only until the next input", async t => {
  const home = fresh();
  const a = await open(t, home, route.scope, {}, "collaborate", dialogue);
  await a.prompt("独立资料甲", [reply("公开回答乙")]);
  const ref = packet(home).records[0].ref;
  for (const access of ["collaborate", "read"]) {
    const b = await open(t, home, route.scope, { customTools: [sampleTool("ordinary", "普通结果")] },
      access, access === "read" ? {} : dialogue);
    await b.prompt("接着讨论", [ordinary(), ordinary(), call("resume"),
      call("recall", { query: "独立资料" }), call("inspect", { ref }),
      ...Array.from({ length: 12 }, ordinary), reply("本轮结束")]);
    assert.equal(b.requests.length, 18);
    for (const [i, messages] of b.requests.entries()) {
      if (i < 3) assert.match(JSON.stringify(background(messages)), /公开回答乙/);
      else {
        assert.equal(background(messages), undefined);
        assert.match(resultText(messages, "resume"), /公开回答乙/);
      }
      if (i >= 4) assert.match(resultText(messages, "recall"), /独立资料甲/);
      if (i >= 5) assert.match(resultText(messages, "inspect"), /独立资料甲/);
    }
    assert.doesNotMatch(JSON.stringify(b.manager.getEntries()), /独立资料甲|公开回答乙|渐知历史资料/);
    await b.prompt("下一轮");
    assert.equal(resultText(b.requests.at(-1), "inspect"), '{"temporary":true}');
  }
  assert.deepEqual(packet(home).records.map(r => r.body),
    ["独立资料甲", "公开回答乙", "接着讨论", "本轮结束", "下一轮", "ok"]);
});

test("recheck revisions, empty results and revoked access before every delivery", async t => {
  const home = fresh();
  const ref = "seed:1";
  function change(key, body) {
    app.require("memory").capture(home, route, "pi-live-v1", {
      key, occurredAt: new Date().toISOString(),
      entries: [{ ref, kind: body ? "interactive" : "removed", body, related: [] }],
    });
  }
  change("seed:1", "修订前甲");
  const b = await open(t, home, route.scope, { customTools: [sampleTool("ordinary", "普通结果")] }, "read");
  await b.prompt("核实", [call("recall", { query: "没有命中" }), call("inspect", { ref }),
    () => { change("seed:2", "修订后乙"); return ordinary(); },
    () => { change("seed:3", ""); return ordinary(); },
    () => { app.require("storage").privacy.change(home, route, "pause"); return ordinary(); },
    () => { app.require("storage").privacy.change(home, route, "unpause"); return ordinary(); },
    reply("结束")]);
  assert.match(resultText(b.requests[2], "inspect"), /修订前甲/);
  assert.match(resultText(b.requests[3], "inspect"), /修订后乙/);
  assert.doesNotMatch(JSON.stringify(b.requests.slice(3)), /修订前甲/);
  assert.match(resultText(b.requests[4], "inspect"), /"status":"invalidated"/);
  assert.match(resultText(b.requests[4], "recall"), /"status":"empty"/);
  assert.doesNotMatch(JSON.stringify(b.requests.slice(4)), /修订后乙/);
  for (const messages of b.requests.slice(5)) {
    assert.equal(queryResult(messages, "inspect").isError, true);
    assert.match(resultText(messages, "recall"), /unavailable/);
    assert.equal(background(messages), undefined);
  }
});

test("history can page past a limited resume and reauthorizes both pages without persisting text", async t => {
  const home = fresh();
  const writer = await open(t, home, route.scope, {}, "capture");
  await writer.prompt("原始片段甲" + "种".repeat(24000));
  await writer.prompt("修正片段乙");
  const reader = await open(t, home, route.scope, { customTools: [sampleTool("ordinary", "普通结果")] }, "read");
  const pages = messages => messages.filter(m => m.toolName === "jianzhi_history" && m.role === "toolResult")
    .map(m => JSON.parse(m.content[0].text.split("\n").at(-1)));
  await reader.prompt("继续", [call("resume"), call("history", { limit: 1 }), () => {
    const [first] = pages(reader.requests.at(-1));
    assert.equal(first.records[0].text, "修正片段乙");
    return call("history", { start: first.next, head: first.head, limit: 1 });
  }, () => {
    const [first, second] = pages(reader.requests.at(-1));
    assert.equal(first.status, "ready");
    assert.match(second.records[0].text, /^原始片段甲/);
    assert.equal(second.records[0].nextOffset, 160);
    assert.equal(second.basis, undefined);
    app.require("storage").privacy.change(home, route, "pause");
    return ordinary();
  }, reply("结束")]);
  assert.match(resultText(reader.requests[1], "resume"), /limited/);
  assert.deepEqual(pages(reader.requests.at(-1)).map(p => p.status), ["unavailable", "unavailable"]);
  assert.doesNotMatch(JSON.stringify(reader.manager.getEntries()), /原始片段甲|修正片段乙/);
});

test("review supplies only the current fragment; a fresh session inherits the completed contribution", async t => {
  const home = fresh();
  const a = await open(t, home);
  const next = call("review", { advance: true });
  const page = messages => JSON.parse(resultText(messages, "review").split("\n").at(-1));
  const start = "独立首段" + "种".repeat(26000) + "改为周三";
  await a.prompt(start, [call("review"), ({ messages }) => {
    const first = page(messages);
    assert.equal(first.status, "more");
    assert.equal(first.basis, undefined);
    assert.ok(first.records[0].body.startsWith("独立首段"));
    return next;
  }, ({ messages }) => {
    const last = page(messages);
    assert.equal(last.status, "complete");
    assert.equal(last.records[0].part, 1);
    assert.ok(last.records[0].body.endsWith("改为周三"));
    assert.doesNotMatch(resultText(messages, "review"), /独立首段/);
    return call("contribute", { basis: last.basis, summary: "改为周三" });
  }, reply("完成")]);
  assert.equal(packet(home).previous.through, 1);
  const receipts = a.manager.getEntries().filter(e => e.message?.toolName === "jianzhi_review");
  assert.equal(receipts.length, 2);
  assert.doesNotMatch(JSON.stringify(receipts), /独立首段|改为周三|basis/);
  const b = await open(t, home);
  await b.prompt("继续");
  assert.equal(background(b.requests[0]).previous.summary, "改为周三");
});

test("a fresh reviewer can compare pinned evidence with a distant correction without persisting the excerpt", async t => {
  const home = fresh();
  const a = await open(t, home, route.scope, {}, "capture");
  await a.prompt("🌱取件柜=LF5831，星期五");
  for (let i = 0; i < 6; i++) await a.prompt(String(i).repeat(40000));
  await a.prompt("改星期三，柜号不变");
  const b = await open(t, home);
  const read = messages => JSON.parse(resultText(messages, "review").split("\n").at(-1));
  const advance = () => call("review", { advance: true });
  await b.prompt("请接续安排", [call("review"), ({ messages }) => {
    const first = read(messages);
    assert.equal(first.records[0].sequence, 1);
    return call("review", { advance: true, keep: [{ record: 0, offset: 1, chars: 10 }] });
  }, advance(), advance(), advance(), advance(), ({ messages }) => {
    const page = read(messages);
    assert.equal(page.status, "complete");
    assert.equal(page.pinned.length, 1);
    assert.equal(page.pinned[0].text, "取件柜=LF5831");
    assert.equal(page.pinned[0].more, true);
    assert.equal(page.pinned[0].sequence, 1);
    assert.match(page.records.at(-2).body, /改星期三/);
    return call("contribute", { basis: page.basis, summary: page.pinned[0].text + "，星期三" });
  }, reply("完成")]);
  const saved = packet(home).previous;
  assert.equal(saved.through, 9);
  assert.equal(saved.summary, "取件柜=LF5831，星期三");
  const receipts = b.manager.getEntries().filter(e => e.message?.toolName === "jianzhi_review");
  assert.equal(receipts.length, 6);
  assert.doesNotMatch(JSON.stringify(receipts), /LF5831|取件柜|星期三|pinned/);
});

test("pinned tool results keep their actual request across queued inputs and late corrections", async t => {
  for (const measured of [0, 1]) {
    const home = fresh();
    const a = await open(t, home, route.scope, { customTools: [sampleTool("batch", "42 ms")] },
      "capture", { ...dialogue, tools: "batch" });
    const omitted = reply("略".repeat(5500));
    const answer = [reply(invoke("batch")), reply("测量完成")];
    const [first, ...rest] = measured === 0 ? [...answer, omitted] : [omitted, ...answer];
    await a.prompt("测甲机", [async () => {
      await a.session.followUp("测乙机");
      return first;
    }, ...rest]);
    const writer = await open(t, home, route.scope, {}, "capture");
    for (const s of ["种".repeat(14000), "叶".repeat(14000), "甲机减 10 ms，乙机不变。"]) await writer.prompt(s);
    const b = await open(t, home);
    await b.prompt("复核", [call("review"),
      call("review", { advance: true, keep: [0, 1, 2, 3].map(record => ({ record })) }), reply("完成")]);
    const page = JSON.parse(resultText(b.requests[2], "review").split("\n").at(-1));
    assert.equal(page.status, "complete");
    assert.match(page.records.at(-2).body, /甲机减/);
    const [,, result, response] = page.pinned;
    const owner = page.pinned[measured];
    assert.equal(result.text, "42 ms");
    assert.deepEqual(result.related, [owner.ref]);
    assert.deepEqual(response.related, [owner.ref, result.ref]);
  }
});

test("review rechecks previous and selected records, rejects over-budget selections and can drop them", async t => {
  const home = fresh();
  const a = await open(t, home);
  await a.prompt("已确认", [({ messages }) => call("contribute", {
    basis: background(messages).basis, summary: "旧理解，仍待复核",
  }), reply("完成")]);
  const writer = await open(t, home, route.scope, {}, "capture");
  for (const s of ["甲", "乙", "丙"]) await writer.prompt(s.repeat(14000));
  const b = await open(t, home, route.scope, {}, "read");
  const pick = fields => call("review", { advance: true, ...fields });
  const read = messages => JSON.parse(resultText(messages, "review").split("\n").at(-1));
  await b.prompt("复核", [call("review"), pick({ keep: [{ record: 2 }] }),
    pick({ keep: [0, 500, 1000].map(offset => ({ record: 0, offset, chars: 500 })) }),
    pick({ keep: [{ record: -1 }, { record: 0, chars: 2 }] }), ({ messages }) => {
      const p = read(messages);
      assert.equal(p.status, "more");
      assert.deepEqual(p.pinned.map(r => r.text), ["旧理解，仍待复核", "甲甲"]);
      return pick({ drop: [0], keep: [{ record: 0, chars: 1 }] });
    }, ({ messages }) => {
      const p = read(messages);
      assert.equal(p.status, "complete");
      assert.deepEqual(p.pinned.map(r => r.text), ["甲甲", "乙"]);
      app.require("storage").privacy.change(home, route, "pause");
      return call("history");
    }, reply("结束")]);
  assert.equal(queryResult(b.requests[2], "review").isError, true);
  assert.match(resultText(b.requests[3], "review"), /3584.*未翻页/);
  assert.doesNotMatch(JSON.stringify(b.requests.at(-1).filter(m => m.role === "toolResult")), /旧理解|甲甲|乙|pinned/);
});

test("review cannot advance after a new input, concurrent update or permission change", async t => {
  const home = fresh();
  const a = await open(t, home);
  const next = call("review", { advance: true });
  await a.prompt("早期依据" + "种".repeat(26000), [call("review"), reply("停止")]);
  await a.prompt("补充", [next, call("review"), () => {
    app.require("memory").capture(home, route, "pi-live-v1", {
      key: "other:1", occurredAt: new Date().toISOString(),
      entries: [{ ref: "other:1", kind: "interactive", body: "并发变更", related: [] }],
    });
    return next;
  }, ({ messages }) => {
    assert.match(resultText(messages, "review"), /unavailable/);
    return call("review");
  }, () => {
    app.require("storage").privacy.change(home, route, "pause");
    return next;
  }, reply("结束")]);
  assert.equal(queryResult(a.requests[3], "review").isError, true);
  assert.doesNotMatch(JSON.stringify(a.requests.at(-1).filter(m => m.role === "toolResult")), /早期依据|basis/);
});

test("a completed review survives limited inspect and three history chunks within four slots", async t => {
  const home = fresh();
  const writer = await open(t, home, route.scope, { customTools: [sampleTool("batch", "42 ms")] },
    "capture", { ...dialogue, tools: "batch" });
  const label = "指定设备=丙机";
  const input = "档".repeat(24000 - label.length) + label;
  await writer.prompt(input, [reply(invoke("batch")), reply("测量完成")]);
  const extra = await open(t, home, route.scope, {}, "capture");
  await extra.prompt("填".repeat(14000));
  const correction = "丙机减 6 ms，丁机不变";
  await extra.prompt(correction);

  const b = await open(t, home);
  const read = (messages, name) => JSON.parse(resultText(messages, name).split("\n").at(-1));
  let basis, owner, head;
  const chunk = offset => call("history", { start: owner, head, limit: 1, chars: 8000, offset });
  await b.prompt("复核", [call("review"), call("review", { advance: true }), ({ messages }) => {
    const record = read(messages, "review").records.findIndex(r => r.kind === "tool:batch");
    assert.ok(record >= 0);
    return call("review", { advance: true, keep: [{ record }] });
  }, ({ messages }) => {
    const page = read(messages, "review");
    assert.equal(page.status, "complete");
    assert.doesNotMatch(JSON.stringify(messages), /指定设备=丙机/);
    basis = page.basis;
    head = page.sequence;
    owner = page.pinned[0].related[0];
    return call("inspect", { ref: page.pinned[0].ref });
  }, ({ messages }) => {
    assert.equal(read(messages, "inspect").status, "limited");
    return chunk(0);
  }, ...[0, 1, 2].map(i => ({ messages }) => {
    const row = read(messages, "history").records[0];
    assert.equal(row.ref, owner);
    const page = read(messages, "review");
    assert.equal(page.status, "complete");
    assert.equal(page.basis, basis);
    if (i < 2) return chunk(row.nextOffset);
    assert.equal(row.nextOffset, null);
    assert.ok(row.text.endsWith(label));
    assert.equal(read(messages, "inspect").status, "expired");
    assert.equal(page.pinned[0].text, "42 ms");
    assert.ok(page.records.some(r => r.body === correction));
    const history = messages.filter(m => m.role === "toolResult" && m.toolName === "jianzhi_history");
    assert.equal(history.map(m => JSON.parse(m.content[0].text.split("\n").at(-1)).records[0].text).join(""), input);
    return call("contribute", { basis, summary: "丙机校正为 36 ms" });
  }), reply("完成")]);
  assert.equal(packet(home).previous.summary, "丙机校正为 36 ms");
});

test("a reserved review is reauthorized, expires on concurrent changes and never pins an incomplete page", async t => {
  const home = fresh();
  const a = await open(t, home);
  const searches = () => ["甲", "乙", "丙", "丁"].map(query => call("recall", { query }));
  const read = messages => JSON.parse(resultText(messages, "review").split("\n").at(-1));
  let basis;
  await a.prompt("旧读数" + "种".repeat(26000), [call("review"), ...searches(), ({ messages }) => {
    assert.equal(read(messages).status, "expired");
    return call("review");
  }, call("review", { advance: true }), ...searches(), ({ messages }) => {
    const page = read(messages);
    assert.equal(page.status, "complete");
    basis = page.basis;
    app.require("memory").capture(home, route, "pi-live-v1", {
      key: "update:1", occurredAt: new Date().toISOString(),
      entries: [{ ref: "update:1", kind: "interactive", body: "撤回旧读数", related: [] }],
    });
    return call("history", { limit: 1 });
  }, ({ messages }) => {
    assert.equal(read(messages).status, "unavailable");
    assert.doesNotMatch(resultText(messages, "review"), /种种|basis/);
    return call("contribute", { basis, summary: "过期理解" });
  }, reply("结束")]);
  assert.equal(queryResult(a.requests.at(-1), "contribute").isError, true);
  assert.equal(app.require("continuity").resume(home, route, 1048576).packet.previous, null);
});

test("bound selectors, replace duplicate reads and distinguish expired and limited results", async t => {
  const home = fresh();
  const a = await open(t, home, route.scope, {}, "capture");
  await a.prompt("大段资料".repeat(6000));
  const b = await open(t, home, route.scope, { customTools: [sampleTool("ordinary", "普通结果")] }, "read");
  const search = query => call("recall", { query });
  await b.prompt("只读", [search("甲"), search("甲"), search("乙"), search("丙"),
    search("大段资料"), call("resume"), ordinary(), reply("结束")]);
  for (const messages of b.requests.slice(-2)) {
    const statuses = messages.filter(m => m.role === "toolResult" && m.toolName.startsWith("jianzhi_"))
      .map(m => JSON.parse(m.content[0].text.split("\n").at(-1)).status);
    assert.deepEqual(statuses, ["expired", "expired", "empty", "empty", "limited", "limited"]);
    assert.doesNotMatch(JSON.stringify(messages), /大段资料大段资料/);
  }
});

test("a new opted-in Pi session uses revised episode evidence without recording the injected understanding", async t => {
  const home = fresh();
  const a = await open(t, home, route.scope, {}, "collaborate", dialogue);
  await a.prompt("雨天不浇水", [reply("了解")]);
  const episodes = app.require("episodes");
  const { basis, records } = episodes.plan(home, route);
  const { ref, sequence } = records[0];
  const title = "合成情景未写入会话";
  episodes.apply(home, route, basis, "demo", { upsert: [{ id: "garden", title, points: [
    { kind: "statement", text: "雨天不浇水", evidence: [{ ref, sequence }] },
  ] }], retire: [] });
  const disabled = await open(t, home, route.scope, {}, "read");
  await disabled.prompt("接续", [call("episodes"), reply("结束")]);
  assert.doesNotMatch(JSON.stringify(disabled.requests), /合成情景/);
  assert.equal(queryResult(disabled.requests.at(-1), "episodes").isError, true);
  const b = await open(t, home, route.scope, { customTools: [sampleTool("ordinary", "普通结果")] },
    "collaborate", { ...dialogue, episodes: true });
  await b.prompt("现在呢", [ordinary(), call("episodes"), () => {
    app.require("memory").capture(home, route, "pi-live-v1", {
      key: "correction", occurredAt: new Date().toISOString(),
      entries: [{ ref, kind: "interactive", body: "改成看土壤湿度", related: [] }],
    });
    return ordinary();
  }, reply("已核对")]);
  for (const messages of b.requests.slice(0, 3)) {
    assert.match(JSON.stringify(messages), /合成情景/);
    assert.match(JSON.stringify(messages), /有后续经历未整理/);
  }
  assert.match(resultText(b.requests[2], "episodes"), /雨天不浇水/);
  assert.match(resultText(b.requests[3], "episodes"), /"invalidated":1/);
  assert.doesNotMatch(JSON.stringify(b.requests[3]), /合成情景|雨天不浇水/);
  assert.match(JSON.stringify(b.requests[3]), /改成看土壤湿度/);
  assert.doesNotMatch(JSON.stringify(b.manager.getEntries()), /合成情景|雨天不浇水/);
  assert.doesNotMatch(JSON.stringify(packet(home)), /合成情景/);
  assert.equal(episodes.current(home, route).through, 2);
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
  const a = await open(t, home, route.scope, { customTools: [sampleTool("ordinary", "普通结果")] });
  await a.prompt("大段资料".repeat(850), [call("resume"), ordinary(), () => {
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
  assert.match(resultText(a.requests[2], "resume"), /pi-live-v1/);
  assert.equal(results[2].isError, true);
  assert.equal(packet(home).previous, null);
});
