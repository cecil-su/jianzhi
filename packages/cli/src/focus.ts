import type { Runtime } from "@jianzhi/kernel";
import type { FocusItem } from "@jianzhi/protocol";
import type { Command } from "commander";

function format(item: FocusItem) {
  const { id, version, title, spec, origin, state } = item;
  const labels = { commitment: "承诺", question: "未决问题", opportunity: "机会", prediction: "预测" };
  const states = { resolved: "有据关闭", exploring: "研究中", observing: "跟进中", candidate: "候选", review: "待复核", dormant: "研究暂停", dismissed: "已停止" };
  const lines = [`${id} v${version} · ${labels[spec.kind]} · ${states[state]}`,
    `${origin.scope}/${origin.ref} #${origin.sequence} · ${title}`];
  if (item.muted) lines.push("已停止提醒");
  if (item.archived) lines.push("已归档");
  if (spec.kind === "commitment") {
    lines.push(`责任：${spec.owner} · 前提：${spec.condition ?? "无"} · 关闭条件：${spec.closeWhen}`);
  }
  const next = { "verify-condition": "先核实前提是否成立", "verify-outcome": "等待完成回执",
    review: "复核新证据", wait: "等待新线索", none: "无需跟进" };
  for (const [role, key] of [["上次进度", "progress"], ["生效依据", "activation"], ["完成依据", "resolution"]] as const) {
    const citation = item[key];
    if (citation) lines.push(`${role}：${citation.ref} #${citation.sequence} · ${item.quotes[key]}`);
  }
  if (item.stale.length) lines.push(`依据已修订：${item.stale.join(", ")}`);
  for (const c of item.pending) lines.push(`待核对：${c.ref} #${c.sequence}`);
  lines.push(next[item.next]);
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

  scoped(group.command("inbox").description("提取并标记本次展示的新线索")).action(({ scope }) => {
    const notices = service().inbox(home(), scope);
    show({ scope, notices }, notices.map(n => [
      `${n.id} v${n.version} · 待核对`,
      ...n.changes.map(c => `${c.evidence.ref} #${c.evidence.sequence} · ${c.quote}`),
    ].join("\n")).join("\n\n") || "暂无新线索。");
  });

  write(group.command("revoke <id>").description("停止此项关注的使用，不删除原经历"))
    .action((id, { scope, expected }) => {
      const result = service().revoke(home(), scope, id, Number(expected));
      show(result, `${id} v${result.version} · 已撤销此项关注的使用许可`);
    });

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

  for (const [action, label] of [["activate", "核验生效前提"], ["progress", "记录研究进度"],
    ["resolve", "人工核实完成回执"], ["rebind", "重新核对已修订的原始经历"]] as const) {
    cite(write(group.command(`${action} <id> <quote>`).description(label)))
      .action((id, quote, { scope, ref, sequence, expected }) => {
        report(service().change(home(), scope, id, Number(expected), {
          action, evidence: { ref, sequence: Number(sequence) }, quote,
        }));
      });
  }

  for (const [action, label] of [["pause", "暂停研究"], ["resume", "继续研究"], ["dismiss", "停止非承诺关注"],
    ["mute", "停止提醒"], ["unmute", "恢复提醒"], ["archive", "归档已处理事项"]] as const) {
    write(group.command(`${action} <id>`).description(label)).action((id, { scope, expected }) => {
      report(service().change(home(), scope, id, Number(expected), { action }));
    });
  }
}
