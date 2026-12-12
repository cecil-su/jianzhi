import type { Runtime } from "@jianzhi/kernel";
import type { ShadowChoice, ShadowGrade, ShadowMetric, ShadowReceipt, ShadowResult } from "@jianzhi/protocol";
import type { Command } from "commander";

function parseOutcome(outcome: string, ref?: string, sequence?: string): ShadowGrade["outcome"] {
  if (outcome === "evidence") {
    if (!ref || !sequence || !/^[1-9]\d*$/u.test(sequence) || !Number.isSafeInteger(Number(sequence))) {
      throw new Error("evidence 需要同时提供原文引用和有效的正整数序号。");
    }
    return { ref, sequence: Number(sequence) };
  }
  if (outcome !== "silent" && outcome !== "unknown") throw new Error("请指定 evidence、silent 或 unknown。");
  if (ref !== undefined || sequence !== undefined) throw new Error("只有 evidence 可以指定引用和序号。");
  return outcome;
}

function choice(value: ShadowChoice | null) {
  return value ? `${value.evidence.ref} #${value.evidence.sequence} · ${value.bytes} 字节` : "静默";
}

function format(result: ShadowReceipt | ShadowResult) {
  if ("ignored" in result) return "没有本轮用户输入，已跳过。";
  if ("savedAt" in result) return `${result.id} · ${result.split} · ${result.savedAt} 已封存\n评分凭据 ${result.seal}`;
  const actual = typeof result.outcome === "string" ? (result.outcome === "silent" ? "应静默" : "未知")
    : `应引用 ${result.outcome.ref} #${result.outcome.sequence}`;
  return [`${result.id} · ${result.split} · ${actual}`, `封存于 ${result.predictedAt} · 评分于 ${result.scoredAt}`,
    `字面检索 · ${choice(result.baseline)}`, `确认项 · ${choice(result.candidate)}`].join("\n");
}

function metric(m: ShadowMetric) {
  return `命中 ${m.hit} · 遗漏 ${m.missed} · 错引 ${m.wrong} · 误提示 ${m.unnecessary} · 正确静默 ${m.correctSilence} · ${m.bytes} 字节`;
}

export function addShadowCommands(cli: Command, runtime: Runtime, home: () => string,
    show: (data: object, message: string) => void, readBatch: () => Promise<unknown>) {
  const group = cli.command("shadow").description("离线封存预测并在事后评估，不改变回答");
  const scoped = (cmd: Command) => cmd.requiredOption("--scope <name>", "本地范围");
  const split = (cmd: Command) => scoped(cmd).requiredOption("--split <name>", "样本组 regression 或 independent");
  const service = () => runtime.require("shadow");

  split(group.command("predict <id>").description("从标准输入读取本轮片段，封存后仅返回凭据"))
    .requiredOption("--agent <id>", "入口标识")
    .requiredOption("--session <id>", "会话标识")
    .requiredOption("--branch <id>", "当前生效的分支")
    .requiredOption("--turn <id>", "本轮标识")
    .requiredOption("--allow <permission>", "仅本次允许 local.shadow")
    .requiredOption("--user-hash <sha256>", "宿主独立核对的本轮用户原文 SHA-256")
    .action(async (id, { scope, split, agent, session, branch, turn, allow, userHash }) => {
      const grant = { id, scope, split, agent, session, branch, turn, allow, userHash };
      const result = service().predict(home(), grant, await readBatch());
      show(result, format(result));
    });

  scoped(group.command("show <id>").description("取回封存凭据，评分后可查看双方选择及结果"))
    .action((id, { scope }) => {
      const result = service().show(home(), scope, id);
      show(result, format(result));
    });

  scoped(group.command("score <id>").description("用封存凭据和后续核实的结果评分"))
    .requiredOption("--seal <value>", "预测时返回的凭据")
    .requiredOption("--outcome <kind>", "应引用 evidence、应静默 silent 或未知 unknown")
    .option("--ref <ref>", "应引用的本地原文")
    .option("--sequence <n>", "应引用的具体修订序号")
    .action((id, { scope, seal, outcome, ref, sequence }) => {
      const result = service().score(home(), { id, scope, seal, outcome: parseOutcome(outcome, ref, sequence) });
      show(result, format(result));
    });

  split(group.command("report").description("查看单个样本组的对照统计"))
    .action(({ scope, split }) => {
      const result = service().report(home(), scope, split);
      show(result, [`${result.split} · 已评估 ${result.evaluated} · 未知 ${result.unknown} · 待评分 ${result.pending}`,
        `字面检索 · ${metric(result.baseline)}`, `确认项 · ${metric(result.candidate)}`].join("\n"));
    });

  scoped(group.command("forget <id>").description("清除指定影子样本，保留防止重复评估的摘要"))
    .action((id, { scope }) => {
      service().forget(home(), scope, id);
      show({ forgotten: true }, "已清除该影子样本。");
    });
}
