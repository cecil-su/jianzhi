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
    show(counts, `已清除 ${counts.records} 条原文、${counts.handoffs} 条交接、${counts.episodeRevisions ?? 0} 个情景版本。旧备份可能仍含原文。`);
  };

  scoped(group.command("status").description("查看范围状态，不读取正文"))
    .action(({ source, scope }) => {
      const result = service().status(home(), destination(source, scope));
      show(result, "范围状态：" + result.state);
    });

  const changes = {
    pause: "暂停该范围的读写",
    unpause: "重新启用已暂停的范围，不恢复旧会话绑定",
    revoke: "永久撤销该范围在本库的使用许可，保留已有副本",
  } as const;
  for (const action of ["pause", "unpause", "revoke"] as const) {
    scoped(group.command(action).description(changes[action])).action(({ source, scope }) => {
      const result = service().change(home(), destination(source, scope), action);
      show(result, "范围状态：" + result.state + "。外部系统的授权需另行处理。");
    });
  }

  scoped(group.command("forget").description("清除同一引用的所有修订、索引及该范围的所有交接和情景版本"))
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
      report(service().purge(home(), destination(source, scope), confirm));
    });

  cli.command("backup <file>").description("在新的绝对路径保存数据库快照")
    .action(file => {
      if (!isAbsolute(file)) throw new Error("请指定备份文件的绝对路径。");
      const result = service().backup(home(), file);
      show(result, `备份完成，摘要 ${result.digest}。省略 ${result.omitted} 个受限范围。恢复需要当前可信原库，请妥善保管。`);
    });

  cli.command("restore <file>").description("使用当前可信原库核对备份，并恢复到新目录")
    .requiredOption("--to <path>", "尚不存在的目标目录（绝对路径）")
    .action((file, { to }) => {
      if (!isAbsolute(file) || !isAbsolute(to)) throw new Error("备份文件和目标目录均须使用绝对路径。");
      const result = service().restore(home(), file, to);
      show(result, `已恢复到新目录，${result.paused} 个保留范围处于暂停状态。原库未被覆盖。`);
    });
}
