# 渐知 · Jianzhi

*A mind that grows with you.*

在共同经历中理解彼此，在持续探索中共同成长。

渐知是独立于具体模型、会话和工具的个人智能核心。**v0.1 初识 · 本地插件原型**支持原生经历、导入、关联回忆、历史回放、手动认知纠正、离线持续关注和手动触发的本地调查。可以选用独立的模型程序进行单轮交流。自动认知更新、后台研究和跨设备迁移仍是后续目标。

根包负责应用装配，`packages/` 提供内核、能力协议和 CLI，`plugins/builtin/` 提供存储、记忆、检索、认知、持续关注和思考。默认通过 Cordis 组合内置能力，外部插件数量为零时仍可使用。SQLite 初始结构为 3，首次保存认知时升级为 4，首次写入关注时升级为 5，首次预留思考运行时升级为 6，首次保存排除记录或备份时升级为 7，首次封存影子样本时升级为 8。参见[技术架构](docs/03-技术架构.md)。

**接手开发：** [当前进度和下一项验收](docs/10-开发路线.md) · [Codex Cloud 环境与首个任务示例](docs/13-云端开发与交接.md) · [工程约定](AGENTS.md)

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
| `ingest --source NAME` / `cursor --source NAME` | 从标准输入导入外部 JSON 快照、读取同步位置 |
| `plugin inspect/install <目录>`、`plugin list` | 静态检查、登记、列出本地外部插件 |
| `plugin enable/disable/doctor/uninstall <ID>` | 启停、检查或移除登记；保留来源文件与经历 |
| `ask <消息> --plugin ID --allow 权限` | 按次使用模型插件；也可用 doctor --probe 替代 ask 和消息 |
| `sync --plugin ID --scope 范围 --allow 权限` | 调用已启用的来源插件，按该 ID 和范围导入经历 |
| `doctor --probe --adapter <绝对路径>` | 通过指定程序发送固定探测消息 |
| `ask <消息> --adapter <绝对路径>` | 仅发送本条消息和模型偏好，不拼接或保存经历 |

回忆默认限定 `--source local --scope main`，每次只访问一条经历流。外部程序的输入、输出和示例详见[接入协议](docs/07-Agent接入.md)。普通操作不执行模型程序。仅选择可信程序；模型调用可能联网或消耗额度。

插件开发与试用见[本地插件协议和离线示例](docs/12-外部插件.md)。[Pi 模型插件](plugins/official/pi/README.md)同仓维护、单独安装；核心安装不包含其模型 SDK。插件登记、启用和本次授权相互独立。

## 数据目录与兼容性

`--home <绝对路径>` 优先于 `JIANZHI_HOME`；默认使用 Windows 的 `%LOCALAPPDATA%/jianzhi`，其他环境或缺少该变量时使用 `~/.jianzhi`。试用请在 init 前指定仓库外的空目录。

`config.json` 默认为 `{"version":1,"model":null}`。可选模型偏好为 `{"provider":"example","id":"example-model"}`，不包含可执行路径或凭据。模型程序是否接受该偏好由具体实现决定。

- 数据库结构 1：首次有效记录或导入时事务升级到 3。结构 2：不自动迁移，保留旧目录，使用对应旧版读取；另建空目录后由外部适配器重新导入获准资料。新结构无法保证与旧版投影完全一致。
- 配置与数据库不跨文件原子提交。缺失其一或版本不兼容时停止，请保留现场，恢复匹配文件对或另选目录。
- 正文、索引和旧备份均为明文。上游删除或撤权不自动清除本地副本。只用允许保留的资料，详见[安全边界](docs/08-安全与数据所有权.md)。

## 设计与开发

[产品定义](docs/01-产品定义与边界.md) · [技术架构](docs/03-技术架构.md) · [实验依据](docs/09-实验依据与验证方案.md) · [开发路线](docs/10-开发路线.md)

贡献前阅读 [AGENTS.md](AGENTS.md)。

## 离线审视与纠正

在仓库外的新空目录设置好 JIANZHI_HOME 后执行。序号取自 remember 输出，expected 是该认知的当前版本。示例假定全新目录。

```sh
node dist/index.js init
node dist/index.js remember "周末想自己做饭" --ref meal
node dist/index.js mind confirm cook "周末想自己做饭" --ref meal --sequence 1 --expected 0
node dist/index.js remember "这周六例外" --ref saturday
node dist/index.js mind confirm once "这周六例外" --ref saturday --sequence 2 --expected 0 --from 2026-12-12T00:00:00+08:00 --until 2026-12-13T00:00:00+08:00
node dist/index.js remember "以后只在周日做饭" --ref change
node dist/index.js mind confirm cook "以后只在周日做饭" --ref change --sequence 3 --expected 1
node dist/index.js mind show --json
```

用 `mind show --personal` 仅查看有效的已确认个人判断。用 `mind show [id] --at <含时区时间>` 回放，`mind restore <id> <旧版本> --expected <当前版本>` 追加恢复。仅当旧依据仍有效才可恢复。首次保存会升级数据库，旧版程序无法打开，使用已有目录前先备份。

`mind propose <id> --expected 0` 从标准输入读一条候选，示例结构如下。将 eventKey 替换为 `recall meal --ref --json` 返回的对应事件键。非默认流需同时指定 --source、--scope 并匹配 cursor 的 instance。候选不能自我确认。见[认知合同](docs/05-记忆与认知.md)。

```json
{"domain":"personal","kind":"inference","text":"可能喜欢做饭","evidence":{"source":"local","scope":"main","instance":"local","ref":"meal","sequence":1,"eventKey":"REPLACE"}}
```

## 持续关注（离线）

以下命令使用仓库外、全新的试验目录。首次建立关注会把数据库升级到 5，旧程序无法打开，使用已有目录前先备份。演示只记录合成回执，不操作外部系统。

```bash
export JIANZHI_HOME="$(mktemp -d)"
node dist/index.js init
node dist/index.js remember "只在本轮开启，随后恢复" --ref trial
node dist/index.js focus add restore commitment --ref trial --sequence 1 --owner "测试者" --condition "实际开启" --close-when "核对恢复回执"
node dist/index.js remember "已开启" --ref opened --link trial
node dist/index.js focus inbox
node dist/index.js focus activate restore "已开启" --ref opened --sequence 2 --expected 2
node dist/index.js remember "已核对恢复" --ref receipt --link trial
node dist/index.js focus resolve restore "已核对恢复" --ref receipt --sequence 3 --expected 3
node dist/index.js focus archive restore --expected 4
node dist/index.js focus show restore
```

- `--sequence` 取自 remember 的经历序号，`--expected` 取自最近一次 focus 操作的关注版本。只读查看用 `focus show [id]`。手动提取新线索用 `focus inbox`，本次返回的每项版本递增一次。没有新线索时不写入。
- `focus add <id> <kind>` 也支持 question、opportunity、prediction，这三类省略责任方、前提与关闭条件。承诺只有在确实无前提时才省略 --condition。可用 --scope 区分本地范围。
- `focus progress` 和 `focus activate` 的参数相同，分别核对进度与生效前提。用 `focus rebind` 复核同一原始引用的新修订。操作者要亲自核对原文及回执含义。
- `focus mute/unmute` 控制提醒，`pause/resume` 控制研究，`dismiss` 停止非承诺事项，`archive` 归档已处理事项，`revoke` 撤销该项关注的使用。每次选一个子命令，例如 `focus mute restore --expected 1`。详见[状态和使用边界](docs/06-自主思考与持续关注.md)。

## 手动思考（离线原型）

`think` 不接受指定题目。每次明确提供一个 local 范围、本轮许可和字节预算。以下示例只用合成数据和内置算法，不需要模型、插件或账号。首次预留运行会升级到结构 6，旧版程序可能无法再打开该库。示例使用独立目录，已有试验库请先备份。

```bash
export JIANZHI_HOME="$(mktemp -d)"
node dist/index.js init
node dist/index.js remember "批量处理能缩短等待吗？" --ref batch
node dist/index.js remember "逐条处理：等待 12 分钟" --ref a --link batch
node dist/index.js remember "批量处理：等待 6 分钟" --ref b --link batch
node dist/index.js think --scope main --allow local.think --bytes 8192 --id first
node dist/index.js remember "批量处理：等待 15 分钟" --ref c --link batch
node dist/index.js think --scope main --allow local.think --bytes 8192 --id second
node dist/index.js think --scope main --allow local.think --bytes 8192
node dist/index.js thoughts first --scope main
```

首轮每组仅有一条记录，静默保存进度。第二轮批量组中位数从 6 分钟变为 10.5 分钟，新增的 15 分钟样本慢于 12 分钟的对照值。第三轮没有新依据，不再调查。这些样本无法证明因果关系。

`thoughts [id] --scope main` 只读查看当时的原文、判断、其他解释、未决问题和消耗。省略标识可查看该范围内的运行历史。调查不会自动改变认知、关闭关注或向外发送消息。支持的问句和使用限制见[自主思考与持续关注](docs/06-自主思考与持续关注.md)。

## 退出、遗忘与旧快照恢复

**首次成功备份或保存排除记录会升级到结构 7，旧程序无法打开。** 下列示例仅使用合成资料。请在新建的独立目录运行。备份用于在可信原库仍可用时复核旧状态，原库丢失时无法核对最新撤权记录，程序会拒绝恢复。

```bash
work="$(mktemp -d)"
export JIANZHI_HOME="$work/live"
node dist/index.js init
node dist/index.js remember "临时选项" --ref trial
node dist/index.js remember "保留记录" --ref keep
node dist/index.js backup "$work/before.jz"
node dist/index.js privacy forget --source local --scope main --ref trial --sequence 1
node dist/index.js restore "$work/before.jz" --to "$work/restored"
node dist/index.js --home "$work/restored" recall "临时选项"
node dist/index.js --home "$work/restored" recall "保留记录"
```

第一次查询应为零条，第二次应找回保留记录。恢复必须指定尚不存在的目标目录。恢复完成后两个目录相互独立，以后在一处遗忘不会追溯修改另一处。旧快照可能仍含已遗忘的明文，请单独妥善保管和处置。

| 命令 | 范围与影响 |
| --- | --- |
| `privacy forget --source local --scope main --ref trial --sequence 1` | 核对引用的最新序号，删除其所有版本、全文索引、关联和受影响的派生历史，保留其他原文。后续拒绝重用该引用 |
| `privacy revoke --source local --scope main` | 停止该来源与范围的全部日常读写，保留本地数据。当前没有解除撤权命令 |
| `privacy purge --source local --scope main --confirm main` | 仅可用于已撤权范围。再次核对范围名后清除整条流，继续阻止使用 |
| `backup <绝对文件路径>` | 生成新快照，排除已撤权范围。不得覆盖已有文件 |
| `restore <快照文件> --to <新目录>` | 由当前原库核对摘要和最新排除记录，恢复时重置模型偏好，不复制插件登记和执行许可 |

以上清除操作不可撤销。单条关注的 `focus revoke` 仅终止该关注。范围撤权不改变外部系统的账号权限。更详细的保留范围、旧版本风险和使用限制见[安全与数据所有权](docs/08-安全与数据所有权.md)。

## 可选 Agent 入口与影子评估

影子评估只记录两种方法在本轮会选哪条原文，或是否静默。它不会把候选送入 `ask`、追加经历、修改认知、启动插件或发送消息。无需安装外部 Agent。首次封存会将数据库升级到结构 8，旧程序无法再使用该库。请在独立试验目录中操作。

构建后可直接运行合成演示和离线对照。

```bash
node scripts/shadow-demo.mjs
node --test tests/shadow-replay.test.mjs
node tests/retrieval-study.mjs
node tests/support-study.mjs
node tests/span-study.mjs
node tests/role-study.mjs
```

演示使用临时库。收到“周末”时，先提交预测，只显示凭据。另一次调用核对正确原文后，才会显示字面检索选中的项目订餐记录和确认项方法选中的个人安排。脚本结束时清理自己的试验目录。

接入程序需从有效会话分支独立核对用户原文，逐次允许 `local.shadow`，通过标准输入传入标明来源的片段。用 `shadow predict` 封存、`shadow score` 事后评分、`shadow show` 复核、`shadow report` 分组查看，或 `shadow forget` 移除样本。详见[入口协议](docs/07-Agent接入.md)。

[中文检索专项](docs/09-实验依据与验证方案.md)用七组合成题复核自然问法、时效、场景和人物关系。`retrieval-study.mjs` 只在临时目录回放这些题，输出逐题结果。`support-study.mjs` 再用 36 道新题区分相关性与证据是否充足。22 道证据题的正确原文均进入前三条，按信息类型重排后最终只命中 9 道。

`span-study.mjs` 用 48 道新题分别核对笔记、直接作答的原句和短答案，并在隐藏唯一依据后重新选择。加入短语位置核对的方法在 32 道有依据题中有 11 道能选对原句且隐藏后静默。

`role-study.mjs` 用另 48 道题检查动作、对象、条件和方向。32 道有依据题中，正确句有 24 道进入前三句。字词匹配仅有 1 道选对且隐藏后静默。使用预制标注逐一核对片段后，程序在全部题目上静默，无法判断区分角色是否有帮助。这里只检验模拟输入，没有调用真实模型。

研究规则只在测试中运行，`recall`、`ask` 和 `shadow predict` 均未接入。

## 按需取回关联上下文

`context` 让可信宿主显式取回本轮问题相关的原文、当前修订、关联和有效确认项。它只读本地指定范围，不启动模型，不自动注入对话，也不能查看影子评估的预测。每次需要独立核对用户原话和分支并授予 `local.context`。候选中的文字可能有误或互相矛盾。

构建后可用独立的合成临时库复现一次漏查和补查。

```sh
node scripts/context-demo.mjs
node tests/context-study.mjs
node tests/context-review.mjs
```

演示先查“茶歇”，能看到预估人数和报数规则。再从同一问题手动选“读书会”，才看到最终报名人数。两次查找都需要宿主明确选词。

独立组 8 道有依据题中，直接检索找齐 3 道，沿显式关联补查找齐 7 道，同时带入更多干扰记录。分开运行的模拟阅读回放只验证引文与判断协议。真实模型的使用效果与成本仍待验证。详见[接入协议](docs/07-Agent接入.md)与[实验结果](docs/09-实验依据与验证方案.md)。
