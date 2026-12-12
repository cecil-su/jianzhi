import type { Runtime } from "@jianzhi/kernel";
import { destination, type Revision } from "@jianzhi/protocol";
import type { Command } from "commander";

export function addMindCommands(cli: Command, runtime: Runtime, home: () => string,
    show: (data: object, message: string) => void, readBatch: () => Promise<unknown>) {
  const group = cli.command("mind").description("审视认知和证据，显式提交纠正");
  const service = () => runtime.require("mind");
  const scoped = (command: Command) => command.option("--source <name>", "来源", "local")
    .option("--scope <name>", "范围", "main");
  const write = (command: Command) => command.requiredOption("--expected <n>", "当前版本，首次为 0");
  const report = (r: Revision) => show(r, `${r.id} v${r.version} · ${r.confirmed ? "用户确认" : "候选"} · ${r.text}`);

  scoped(group.command("show [id]").description("查看当前和历史判断及依据"))
    .option("--at <time>", "按本地获知时间回放，须含时区")
    .option("--personal", "仅看时点内有效的已确认个人判断")
    .action((id, { source, scope, at, personal }) => {
      const route = destination(source, scope);
      const values = personal ? service().personal(home(), route, at) : service().review(home(), route, at);
      const items = values.filter(r => !id || r.id === id);
      const labels = { confirmed: "用户确认", candidate: "候选", review: "待复核", superseded: "已取代", outside: "区间外" };
      show({ source, scope, items }, items.map(r => [
        `${r.id} v${r.version} · ${labels[r.state]} · ${r.domain}/${r.kind} · ${r.savedAt}`,
        r.text, `依据 ${source}/${scope} · ${r.evidence.ref} #${r.evidence.sequence} · ${r.quote}`,
        r.basedOn && `派生自 ${r.basedOn.id} v${r.basedOn.version}`,
        r.interval && `适用 [${r.interval.from}, ${r.interval.until})`,
      ].filter(Boolean).join("\n")).join("\n\n") || "暂无认知。");
    });

  write(scoped(group.command("propose <id>").description("从标准输入读取一条候选 JSON")))
    .action(async (id, { source, scope, expected }) => {
      report(service().save(home(), destination(source, scope), id, Number(expected), await readBatch()));
    });

  write(group.command("confirm <id> <text>").description("以完整本地原话确认或纠正个人判断"))
    .option("--scope <name>", "范围", "main")
    .requiredOption("--ref <ref>", "原文引用").requiredOption("--sequence <n>", "经历序号")
    .option("--from <time>", "例外起点").option("--until <time>", "例外终点，不含")
    .action((id, text, { scope, expected, ref, sequence, from, until }) => {
      const interval = from === undefined && until === undefined ? undefined : { from, until };
      report(service().confirm(home(), scope, id, Number(expected), { text, ref, sequence: Number(sequence), interval }));
    });

  write(scoped(group.command("restore <id> <version>").description("复核旧依据并追加恢复版本")))
    .action((id, version, { source, scope, expected }) => {
      report(service().restore(home(), destination(source, scope), id, Number(expected), Number(version)));
    });
}
