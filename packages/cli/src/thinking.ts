import { randomUUID } from "node:crypto";
import type { Runtime } from "@jianzhi/kernel";
import type { ThinkRequest, ThinkRun } from "@jianzhi/protocol";
import type { Command } from "commander";

function format(run: ThinkRun) {
  const { origin, usage, result } = run;
  const lines = [
    `运行 ${run.id} · ${origin.scope}/${origin.ref} #${origin.sequence}`,
    `离线调用 ${usage.calls ?? "未知"} 次，输入 ${usage.inputBytes} 字节，输出 ${usage.outputBytes ?? "未知"} 字节`,
  ];
  if (!result) lines.push("依据不足，本轮未形成判断。");
  else {
    const refs = (indices: number[]) => indices.map(i => {
      const c = run.evidence[i]!;
      return `${c.ref} #${c.sequence}`;
    }).join("、");
    lines.push(result.finding, `依据：${refs(result.supporting)}`,
      `反例：${refs(result.counter) || "本轮未识别"}`, `其他解释：${result.alternative}`,
      `未决：${result.unknown}`, `接续条件：${result.resumeWhen}`);
  }
  return lines.join("\n");
}

export function addThinkingCommands(cli: Command, runtime: Runtime, home: () => string,
    show: (data: object, message: string) => void) {
  cli.command("think").description("在一个本地范围内离线选题，至多调查一个问题")
    .requiredOption("--scope <name>", "本次允许的 local 范围")
    .requiredOption("--allow <permission>", "本次仅支持 local.think")
    .requiredOption("--bytes <n>", "本次输入与输出的合计字节上限，至多 65536")
    .option("--id <id>", "运行标识，默认随机生成")
    .action(async ({ scope, allow, bytes, id }) => {
      const request: ThinkRequest = { id: id ?? randomUUID(), scope, model: "offline",
        budget: { calls: 1, bytes: Number(bytes), timeoutMs: 5000 } };
      const run = await runtime.require("thinking").offline(home(), request, {
        signal: runtime.signal,
        permits: r => allow === "local.think" && r.model === "offline" && r.scope === scope && r.id === request.id,
      });
      show({ run }, run ? format(run) : "没有可继续调查的新线索。");
    });
}
