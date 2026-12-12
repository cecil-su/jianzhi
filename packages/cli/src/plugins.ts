import { checkPlugin, inspectPlugin, installPlugin, listPlugins, type Runtime, setEnabled, uninstallPlugin } from "@jianzhi/kernel";
import type { Command } from "commander";

export function addPluginCommands(cli: Command, runtime: Runtime, home: () => string, show: (data: object, message: string) => void) {
  const plugins = cli.command("plugin").description("管理本地外部插件（不执行插件程序）");

  plugins.command("list").description("查看登记和文件状态").action(() => {
    const items = listPlugins(home());
    show({ plugins: items }, items.map(p =>
      `${p.id} · ${p.version ?? "?"} · ${p.enabled ? `启用 ${p.enabledCapabilities.join(", ")}` : "停用"} · ${p.state} · ${p.provides.join(", ")}`
    ).join("\n") || "没有已登记的外部插件。");
  });

  plugins.command("inspect <directory>").description("静态检查本地插件目录").action(directory => {
    const info = inspectPlugin(directory);
    show(info, JSON.stringify(info, null, 2));
  });

  plugins.command("install <directory>").description("登记现有目录，不复制或执行文件；默认停用").action(directory => {
    const info = installPlugin(home(), directory);
    show(info, `已登记 ${info.manifest.id} · 默认停用 · 未授权执行`);
  });

  plugins.command("doctor <id>").description("核对登记与当前文件").action(id => {
    const info = checkPlugin(home(), id, runtime.available);
    show(info, JSON.stringify(info, null, 2));
  });

  for (const [command, enabled] of [["enable", true], ["disable", false]] as const) {
    plugins.command(`${command} <id>`).description(enabled ? "启用，不自动授权" : "停用，保留经历")
      .option("--capability <name>", "仅变更一项能力，默认全部")
      .action((id, { capability }) => {
        const info = setEnabled(home(), id, enabled, capability);
        show(info, `${id} · ${capability ?? "全部能力"} · ${enabled ? "已启用，未授权执行" : "已停用"}`);
      });
  }

  plugins.command("uninstall <id>").description("移除已停用插件的登记，保留源文件和经历").action(id => {
    show(uninstallPlugin(home(), id), `已移除 ${id} 的登记；插件文件和经历保留。`);
  });
}
