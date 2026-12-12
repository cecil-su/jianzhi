#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { Command } from "commander";
import { steward } from "./adapters/steward.js";
import { dataHome } from "./config.js";
import { recall } from "./memory/recall.js";
import { sync } from "./memory/sync.js";
import { initialize, status } from "./storage/database.js";

const cli = new Command()
  .name("jianzhi")
  .description("渐知 · 个人智能核心")
  .version(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version)
  .option("--home <path>", "指定独立数据目录（绝对路径）")
  .option("--json", "输出结构化结果");

function home() {
  return dataHome(cli.opts().home);
}

function report(result: ReturnType<typeof status>, label: string, probe?: { provider: string; id: string; tokens: number }) {
  if (cli.opts().json) {
    console.log(JSON.stringify({ ok: true, ...result, probe }));
    return;
  }
  console.log([
    `渐知 · ${label}`,
    `数据目录：${result.home}`,
    `SQLite 结构版本：${result.schemaVersion}`,
    `初始化时间：${result.initializedAt}`,
    `模型配置：${result.model.provider}/${result.model.id}`,
    probe ? `模型探测通过：${probe.id} · ${probe.tokens} tokens` : "未发送模型请求",
  ].join("\n"));
}

cli.command("init").description("创建本地配置和数据库，保留已有数据").action(() => {
  const result = initialize(home());
  report(result, result.created ? "初始化完成" : "已初始化，未修改");
});

cli.command("status").description("离线检查配置和数据库").action(() => {
  report(status(home()), "本地状态正常");
});

cli.command("doctor").description("检查本地状态，可选模型探测")
  .option("--probe", "使用 Pi 凭据发送一次固定测试消息，可能消耗额度")
  .action(async ({ probe }) => {
    const result = status(home(), { check: true });
    if (!probe) return report(result, "本地检查通过");
    const { probeModel } = await import("./adapters/model/pi.js");
    report(result, "检查通过", await probeModel(result.model));
  });

function taskId(value: string | undefined) {
  if (!value || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error("请用 --task 指定单个正整数任务编号。");
  }
  return Number(value);
}

cli.command("sync").description("只读同步一个获准使用的 Steward 任务到本地")
  .option("--steward <path>", "指定 Steward 数据库的绝对路径")
  .option("--task <id>", "指定单个任务编号")
  .action(({ steward: file, task }) => {
    const id = taskId(task);
    if (!file) throw new Error("请用 --steward 指定来源库。");
    const result = sync(home(), steward(file), id);
    console.log(cli.opts().json ? JSON.stringify({ ok: true, ...result }) :
      `#${id} · v${result.version} · 序号 ${result.sequence} · 新增 ${result.addedEvents} 个事件、${result.addedRecords} 条记录`);
  });

cli.command("recall <query>").description("在已同步任务中按原文片段或完整引用回忆")
  .option("--task <id>", "指定单个任务编号")
  .option("--at <time>", "按来源可见时间回放，须含时区")
  .action((query, { task, at }) => {
    const result = recall(home(), taskId(task), query, at);
    if (cli.opts().json) return console.log(JSON.stringify({ ok: true, ...result }));
    console.log(`#${result.taskId} · ${result.asOf ?? "本地最近同步"} · ${result.records.length} 条资料`);
    const labels = { match: "命中", revision: "同项最新版本", linked: "明确关联", "task-context": "同任务背景，需核实相关性" };
    for (const record of result.records) {
      const replaced = record.replacedBySequence ? ` · 已由序号 ${record.replacedBySequence} 替代` : "";
      console.log(stripVTControlCharacters(
        `[${labels[record.reason]}] ${record.ref} · ${record.kind} · 序号 ${record.sequence} · ${record.visibleAt}${replaced}\n${record.body}`));
    }
    if (result.truncated) console.log("结果已截断，可能缺少相关依据，请缩小检索范围。");
  });

try {
  await cli.parseAsync();
} catch (error) {
  const message = error instanceof Error ? error.message : "操作失败";
  console.error(cli.opts().json ? JSON.stringify({ ok: false, error: message }) : `渐知：${message}`);
  process.exitCode = 1;
}
