import { randomUUID } from "node:crypto";
import type { Runtime } from "@jianzhi/kernel";
import type { ThinkReport, ThinkRequest } from "@jianzhi/protocol";
import type { Command } from "commander";

function format({ run, question, records, outdated, previousFinding }: ThinkReport) {
  const { origin, usage, result, delta } = run;
  const status = { reserved: "已预留，结果未知", stopped: "未采纳", abstained: "未形成判断", completed: "已记录" };
  const lines = [
    `${run.id} · ${run.savedAt} · ${status[run.status]} · ${run.communication === "review" ? "待阅" : "静默"}`,
    `${origin.scope}/${origin.ref} #${origin.sequence} · ${question}`,
    `${run.model} 调用 ${usage.calls ?? "未知"} 次，输入 ${usage.inputBytes} 字节，输出 ${usage.outputBytes ?? "未知"} 字节，耗时 ${usage.elapsedMs} 毫秒`,
  ];
  if (outdated) lines.push("部分依据已被修订，以下为当时记录。");
  if (run.reason) lines.push(`停止原因：${run.reason}`);
  if (delta) {
    lines.push(`接续 ${delta.previousId} · 新增 ${delta.added.length} 条，修订 ${delta.revised.length} 条，移出 ${delta.removed} 条`);
    if (previousFinding) lines.push(`上次判断（${delta.reused ? "作为背景" : "仅供对照"}）：${previousFinding}`);
  }
  if (result) {
    lines.push(`本次判断：${result.finding}`);
    for (const [i, record] of records.entries()) {
      const c = run.evidence[i]!;
      const role = result.counter.includes(i) ? "反例" : result.supporting.includes(i) ? "依据" : "审查";
      const change = delta?.added.includes(i) ? " · 新增" : delta?.revised.includes(i) ? " · 修订" : "";
      lines.push(`[${role}${change}] ${c.ref} #${c.sequence} · ${record}`);
    }
    lines.push(`其他解释：${result.alternative}`, `未决：${result.unknown}`, `接续条件：${result.resumeWhen}`);
  }
  return lines.join("\n");
}

export function addThinkingCommands(cli: Command, runtime: Runtime, home: () => string,
    show: (data: object, message: string) => void) {
  cli.command("thoughts [id]").description("按运行标识或范围查看思考进度与当时的原文")
    .requiredOption("--scope <name>", "指定 local 范围")
    .action((id, { scope }) => {
      const reports = runtime.require("thinking").history(home(), scope, id);
      show({ reports }, reports.map(format).join("\n\n") || "暂无可查看的运行记录。");
    });

  cli.command("think").description("在一个本地范围内离线选题，至多调查一个问题")
    .requiredOption("--scope <name>", "本次允许的 local 范围")
    .requiredOption("--allow <permission>", "本次仅支持 local.think")
    .requiredOption("--bytes <n>", "本次输入与输出的合计字节上限，至多 65536")
    .option("--id <id>", "运行标识，默认随机生成")
    .action(async ({ scope, allow, bytes, id }) => {
      const request: ThinkRequest = { id: id ?? randomUUID(), scope, model: "offline",
        budget: { calls: 1, bytes: Number(bytes), timeoutMs: 5000 } };
      const thinking = runtime.require("thinking");
      const path = home();
      const run = await thinking.offline(path, request, {
        signal: runtime.signal,
        permits: r => allow === "local.think" && r.model === "offline" && r.scope === scope && r.id === request.id,
      });
      if (!run) return show({ run: null }, "没有可继续调查的新线索。");
      if (run.communication === "silent") {
        const { id, status, usage, communication } = run;
        return show({ run: { id, status, usage, communication } }, `已记录本轮进度，暂无待阅发现。运行标识 ${id}`);
      }
      const [report] = thinking.history(path, scope, run.id);
      if (!report) throw new Error("该运行已不可查看。");
      show(report, format(report));
    });
}
