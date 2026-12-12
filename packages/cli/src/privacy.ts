import { isAbsolute } from "node:path";
import type { Runtime } from "@jianzhi/kernel";
import { destination, type PrivacyCounts } from "@jianzhi/protocol";
import type { Command } from "commander";

export function addPrivacyCommands(cli: Command, runtime: Runtime, home: () => string,
    show: (data: object, message: string) => void) {
  const service = () => {
    const privacy = runtime.require("storage").privacy;
    if (!privacy) throw new Error("当前存储不支持资料管理与恢复。");
    return privacy;
  };
  const group = cli.command("privacy").description("撤销本地使用许可或清除指定资料");
  const scoped = (cmd: Command) => cmd.requiredOption("--source <name>", "来源，原生记录填 local")
    .requiredOption("--scope <name>", "本次操作的范围");
  const report = (counts: PrivacyCounts) => {
    show(counts, `已清除 ${counts.records} 条原文、${counts.mind} 条认知修订、` +
      `${counts.focus} 条关注修订和 ${counts.thinking} 条思考记录。` +
      (counts.shadow ? `已清除 ${counts.shadow} 个影子样本。` : "") + "旧备份可能仍含原文。");
  };

  scoped(group.command("revoke").description("停止使用指定来源和范围内的资料，保留本地副本"))
    .action(({ source, scope }) => {
      const result = service().revoke(home(), destination(source, scope));
      show(result, "已撤销该范围的本地使用许可。外部系统的授权需另行处理。");
    });

  scoped(group.command("forget").description("清除同一引用的所有修订、索引及关联的派生记录"))
    .requiredOption("--ref <id>", "要遗忘的原文引用")
    .requiredOption("--sequence <n>", "该引用最新修订的经历序号")
    .action(({ source, scope, ref, sequence }) => {
      const n = Number(sequence);
      if (!/^[1-9]\d*$/u.test(sequence) || !Number.isSafeInteger(n)) throw new Error("请提供有效的正整数序号。");
      report(service().forget(home(), destination(source, scope), ref, n));
    });

  scoped(group.command("purge").description("清除已撤权范围内的全部本地资料"))
    .requiredOption("--confirm <name>", "再次输入与 --scope 完全相同的范围名")
    .action(({ source, scope, confirm }) => {
      if (confirm !== scope) throw new Error("清除确认与范围不一致。");
      report(service().purge(home(), destination(source, scope)));
    });

  cli.command("backup <file>").description("在新的绝对路径保存数据库快照")
    .action(file => {
      if (!isAbsolute(file)) throw new Error("请指定备份文件的绝对路径。");
      const result = service().backup(home(), file);
      show(result, `备份完成，摘要 ${result.digest}。恢复需要当前可信原库，请妥善保管。`);
    });

  cli.command("restore <file>").description("使用当前可信原库核对备份，并恢复到新目录")
    .requiredOption("--to <path>", "尚不存在的目标目录（绝对路径）")
    .action((file, { to }) => {
      if (!isAbsolute(file) || !isAbsolute(to)) throw new Error("备份文件和目标目录均须使用绝对路径。");
      const result = service().restore(home(), file, to);
      const warning = result.isolatedFocuses ? `另有 ${result.isolatedFocuses} 项旧关注因状态变化或撤权被隔离，请在原库核对。` : "";
      show(result, "已核对备份并恢复到新目录。原库未被覆盖。" + warning);
    });
}
