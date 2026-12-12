#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { Command } from "commander";
import { dataHome } from "./config.js";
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

try {
  await cli.parseAsync();
} catch (error) {
  const message = error instanceof Error ? error.message : "操作失败";
  console.error(cli.opts().json ? JSON.stringify({ ok: false, error: message }) : `渐知：${message}`);
  process.exitCode = 1;
}
