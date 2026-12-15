# 渐知 · Jianzhi

*A mind that grows with you.*

在共同经历中理解彼此，在持续探索中共同成长。

渐知是独立于具体模型、会话和工具的个人智能核心。**v0.1 初识**优先让不同 Agent 接续同一段讨论。当前 CLI 可在独立进程之间交接，区分 Agent 贡献和后续经历，支持原生记录、导入、关联回忆和历史回放。可选 [Pi 扩展](plugins/official/pi/README.md)支持受限的跨会话接续。采集默认仅含交互输入，可显式选择保留最终公开答复和指定工具的文本结果。范围控制、遗忘和快照恢复已通过合成验证。Pi 新会话已在有限试用中接续过项目讨论，长期协作效果仍待评估。

根包负责应用装配，`packages/` 提供内核、能力协议和 CLI，`plugins/builtin/` 提供存储、记忆、检索和接续。默认通过 Cordis 组合内置能力，外部插件数量为零时仍可使用。参见[技术架构](docs/03-技术架构.md)。

**接手开发：** [当前进度和下一项验收](docs/10-开发路线.md) · [可选云端环境与验证示例](docs/13-云端开发与交接.md) · [工程约定](AGENTS.md)

## 从零开始

使用 [.node-version](.node-version) 指定的 Node.js 和 npm 11，在本仓库执行。无需其他系统、账号或模型。不要从 npm 安装同名包。以下示例会写入数据，建议先将 `JIANZHI_HOME` 指向仓库外独立的空目录（绝对路径）。

```sh
npm ci --ignore-scripts
npm test
node dist/index.js init
node dist/index.js remember "我想尝试每天散步半小时" --ref walk
node dist/index.js remember "下雨时改在室内运动" --ref rain --link walk
node dist/index.js recall "散步"
node dist/index.js remember "工作日散步二十分钟" --ref walk
node dist/index.js recall "半小时"
```

第一次回忆应看到散步和雨天安排。第二次命中旧说法时，会同时展示修订后的版本。相同引用表示**整体修订**，要保留该记录自身的关联请再次传入 `--link`。不同事项可选用独立的 `--scope`。

`npm test` 先编译再进行离线测试。只编译用 `npm run build`，运行命令也可以用 `npm start -- <命令>`。加 `--json` 获取结构化结果，调用方同时检查退出码。

| 命令 | 行为 |
| --- | --- |
| `init` / `status` / `doctor` | 初始化、只读查看状态、额外检查 SQLite |
| `remember <正文> [--ref ID] [--link ID...]` | 在 local 来源追加原生经历；引用缺省时生成 UUID |
| `recall <查询> [--ref] [--at 2026-01-01T08:00:00+08:00]` | 回忆原文片段或按完整引用定位，可回放到来源可见时点 |
| `history --scope NAME [--source NAME] [--order older\|newer] [--query TEXT] [--kind KIND]` | 从最近或最早开始分页查阅当前有效原文；用 start、head 翻页，不生成贡献依据。见[查阅合同](docs/07-Agent接入.md) |
| `resume --scope NAME [--source NAME] [--bytes N]` | 只读获取最近贡献及待复核记录，不自动确认或消耗进度 |
| `review --scope NAME [--source NAME] [--after CURSOR]` | 完整包超限时从头逐页复核，末页才提供贡献依据；普通 history 查阅保持只读 |
| `contribute --scope NAME [--source NAME]` | 从标准输入提交经复核的 Agent 摘要和接续位置；首次成功时确保数据库至少为结构 9 |
| `episodes --scope NAME [--source NAME] [--revision N]` | 离线查看情景、整理位置及证据引用，历史版本仍过滤失效项 |
| `organize --scope NAME [--source NAME] --plugin ID --allow 权限` | 手动启动一次[独立增量整理](docs/07-Agent接入.md)，可能发送原文并保存新版本 |
| `privacy status/pause/unpause/revoke/forget/purge` | 显式指定 --source 和 --scope，查看范围状态、暂停、恢复、永久撤权或清除 |
| `backup <file>` / `restore <file> --to <dir>` | 备份至新文件；用当前原库核验后恢复到全新目录。均需绝对路径 |
| `ingest --source NAME` / `cursor --source NAME` | 从标准输入导入外部 JSON 快照、读取同步位置 |
| `plugin inspect/install <目录>`、`plugin list` | 静态检查、登记、列出本地外部插件 |
| `plugin enable/disable/doctor/uninstall <ID>` | 启停、检查或移除登记；保留来源文件与经历 |
| `ask <消息> --plugin ID --allow 权限` | 按次使用模型插件；也可用 doctor --probe 替代 ask 和消息 |
| `sync --plugin ID --scope 范围 --allow 权限` | 调用已启用的来源插件，按该 ID 和范围导入经历 |
| `doctor --probe --adapter <绝对路径>` | 通过指定程序发送固定探测消息 |
| `ask <消息> --adapter <绝对路径>` | 仅发送本条消息和模型偏好，不拼接或保存经历 |

回忆默认限定 `--source local --scope main`，每次只访问一条经历流。外部程序的输入、输出和示例详见[接入协议](docs/07-Agent接入.md)。普通操作不执行模型程序。仅选择可信程序；模型调用可能联网或消耗额度。

插件开发与试用见[本地插件协议和离线示例](docs/12-外部插件.md)。[Pi 模型插件和接续扩展](plugins/official/pi/README.md)同仓维护、单独安装。前者让渐知调用 Pi，后者让 Pi 调用渐知，互不自动启用；核心安装不包含模型 SDK。插件登记、启用和本次授权相互独立。

## 换一个会话继续

用独立的合成试用目录，先按上文构建、初始化并设置 `JIANZHI_HOME`。以下为 Bash 示例。每个主题分支用独立范围，换会话时复用同一范围。不同来源用同一个 `--source` 读写各自的交接。

```bash
node dist/index.js remember "讨论下周的浇水安排" --scope garden/main
node dist/index.js resume --scope garden/main
# 阅读返回的经历后，把下面的 BASIS 替换成这次输出的 basis。
echo '{"version":1,"agent":"demo","session":"one","basis":"BASIS","summary":"建议周五浇水，时间待定。"}' | node dist/index.js contribute --scope garden/main
node dist/index.js remember "周五不在家，改到周三。" --scope garden/main
node dist/index.js --json resume --scope garden/main
```

最后一次应返回 `packet.state=review`：旧建议在 `previous`，后来单独表达的变化在 `records`。新 Agent 需结合两者重新判断。总结不是用户确认；接续不调用模型，不会修改 ask 的输入。限制和冲突处理见[接续合同](docs/07-Agent接入.md)。

## 停用、遗忘和恢复

以下示例仅用于刚才的独立合成库。暂停保留数据并阻止该范围的新读写。重新启用后，已失效的会话绑定和旧贡献请求仍需重新建立。

```sh
node dist/index.js privacy pause --source local --scope garden/main
node dist/index.js privacy status --source local --scope garden/main
node dist/index.js privacy unpause --source local --scope garden/main
```

遗忘单条引用会清除该范围的全部交接摘要。永久撤权与清空是分开的操作。快照省略暂停或撤权的范围，恢复依赖可信原库，无法用于丢失原库后的独立灾备。操作前阅读[保护与退出步骤](docs/08-安全与数据所有权.md)。

## 数据目录与兼容性

`--home <绝对路径>` 优先于 `JIANZHI_HOME`；默认使用 Windows 的 `%LOCALAPPDATA%/jianzhi`，其他环境或缺少该变量时使用 `~/.jianzhi`。试用请在 init 前指定仓库外的空目录。

`config.json` 默认为 `{"version":1,"model":null}`。可选模型偏好为 `{"provider":"example","id":"example-model"}`，不包含可执行路径或凭据。模型程序是否接受该偏好由具体实现决定。

- 数据库结构 1：首次有效记录或导入时事务升级到 3。结构 2：不自动迁移，保留旧目录，使用对应旧版读取；另建空目录后由外部适配器重新导入获准资料。新结构无法保证与旧版投影完全一致。
- 新库为结构 3。只读接续不升级。首次成功贡献将结构 3 升至 9；保护修改或备份至少需要结构 10，首次成功保存情景会升级到结构 11。旧程序无法打开新结构；保留原库，先在独立副本试用。4–8 属于独立原型，本分支拒绝打开，不跨分支迁移。
- 配置与数据库不跨文件原子提交。缺失其一或版本不兼容时停止，请保留现场，恢复匹配文件对或另选目录。
- 正文和索引以明文保存。上游删除或撤权不自动清除已保存副本。本地遗忘不处理独立备份、Pi 历史或外部系统。只用允许保留的资料，详见[安全边界](docs/08-安全与数据所有权.md)。

## 设计与开发

[产品定义](docs/01-产品定义与边界.md) · [技术架构](docs/03-技术架构.md) · [实验依据](docs/09-实验依据与验证方案.md) · [开发路线](docs/10-开发路线.md)

贡献前阅读 [AGENTS.md](AGENTS.md)。
