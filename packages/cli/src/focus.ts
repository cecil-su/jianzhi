import type { Runtime } from "@jianzhi/kernel";
import type { FocusItem } from "@jianzhi/protocol";
import type { Command } from "commander";

function format(item: FocusItem) {
  const { id, version, title, spec, origin, state } = item;
  const labels = { commitment: "承诺", question: "未决问题", opportunity: "机会", prediction: "预测" };
  const states = { observing: "跟进中", candidate: "候选", review: "待复核", dormant: "研究暂停", dismissed: "已停止" };
  const lines = [`${id} v${version} · ${labels[spec.kind]} · ${states[state]}`,
    `${origin.scope}/${origin.ref} #${origin.sequence} · ${title}`];
  if (spec.kind === "commitment") {
    lines.push(`责任：${spec.owner} · 前提：${spec.condition ?? "无"} · 关闭条件：${spec.closeWhen}`);
  }
  return lines.join("\n");
}

export function addFocusCommands(cli: Command, runtime: Runtime, home: () => string,
    show: (data: object, message: string) => void) {
  const group = cli.command("focus").description("在本地跟进承诺、问题、机会和预测");
  const scoped = (cmd: Command) => cmd.option("--scope <name>", "本地范围", "main");
  const write = (cmd: Command) => scoped(cmd).requiredOption("--expected <n>", "当前关注版本");
  const cite = (cmd: Command) => cmd.requiredOption("--ref <ref>", "原生经历引用")
    .requiredOption("--sequence <n>", "经历序号");
  const service = () => runtime.require("focus");
  const report = (r: FocusItem) => show(r, format(r));

  scoped(group.command("show [id]").description("查看当前关注及依据")).action((id, { scope }) => {
    const items = service().show(home(), scope, id);
    show({ scope, items }, items.map(format).join("\n\n") || "暂无关注。");
  });

  cite(scoped(group.command("add <id> <kind>").description("建立 commitment、question、opportunity 或 prediction")))
    .option("--owner <text>", "承诺责任方").option("--condition <text>", "待验证的生效前提")
    .option("--close-when <text>", "承诺关闭条件")
    .action((id, kind, { scope, ref, sequence, owner, condition, closeWhen }) => {
      report(service().change(home(), scope, id, 0, {
        action: "add", origin: { ref, sequence: Number(sequence) },
        spec: { kind, ...(owner !== undefined && { owner }), ...(condition !== undefined && { condition }),
          ...(closeWhen !== undefined && { closeWhen }) },
      }));
    });

  for (const [action, label] of [["pause", "暂停研究"], ["resume", "继续研究"], ["dismiss", "停止非承诺关注"]] as const) {
    write(group.command(`${action} <id>`).description(label)).action((id, { scope, expected }) => {
      report(service().change(home(), scope, id, Number(expected), { action }));
    });
  }
}
