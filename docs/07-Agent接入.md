# 外部能力接入协议

核心可以完全离线使用。外部来源负责读取、鉴权和解释专属格式；模型程序负责模型选择与认证。核心只按显式命令读取登记或指定目录，不根据经历执行代码，也不要求外部系统理解内部数据库结构。带 --plugin 的模型请求和 sync 使用[外部插件协议](12-外部插件.md)，复用下述业务数据格式。

## 经历协议 v1

外部程序先用 `cursor --source journal --scope garden --json` 读取 cursor（尚无记录为 null），再通过标准输入给 `ingest --source journal --scope garden --json` 传入完整的 UTF-8 JSON 对象，最大 32 MiB。二者显式使用同一 `--home`。示例：

```json
{
  "version": 1,
  "instance": "garden-a",
  "revision": 1,
  "events": [
    {
      "key": "page-1",
      "occurredAt": "2026-01-01T09:00:00+08:00",
      "entries": [
        { "ref": "seed", "kind": "observation", "body": "薄荷发芽了" },
        { "ref": "water", "kind": "decision", "body": "明天开始少量浇水", "related": ["seed"] }
      ]
    }
  ]
}
```

用 `recall 薄荷 --source journal --scope garden` 查看两条资料。JSON 响应由退出码和 ok 标识成功，导入结果包含 revision、sequence、addedEvents、addedRecords。调用方不要记录原文或将失败当成空结果。

- source + scope 定位一条流，local 保留给原生记录。instance 绑定实际来源实例；同一流内不可替换。标识使用 1–160 位字母、数字、点、下划线、冒号、斜杠或连字符，首位须为字母或数字。不要使用凭据或私人路径。
- revision 为递增正整数。events 非空，按来源顺序排列，key 在流内唯一。相同版本和相同规范化内容幂等；版本回退、同版追加、前缀改写、重复键均拒绝。仅新增部分入库，事件、索引和游标同事务提交。摘要核对一致性，不认证发送者。
- occurredAt 和可选 availableAt 使用带时区的 ISO 8601 时间。回放不会在正文可见前展示内容。无正文事件可传空 entries。每事件最多 1000 条，同一事件内 ref 唯一。
- ref 是稳定引用；kind 是来源提供的类型标签，不能作为用户授权。body 最多 262144 个 UTF-16 码元。related 最多 256 个同流引用，不推断跨流关系。修订传同 ref 的完整新内容，移除用 kind=removed、空正文及空关联；历史仍保留。

## 模型协议 v1

兼容入口：`ask` 和 `doctor --probe` 可使用本次显式指定的 `--adapter`。核心用当前 Node 直接启动绝对路径的 .js、.mjs 或 .ts 文件，不经 shell。输入为标准输入 JSON；模型程序自行选择默认模型或使用 model 偏好。不得把历史许可当作请求。探测消息为 `Reply with exactly JIANZHI_OK`，预期回复 `JIANZHI_OK`。

```json
{"version":1,"model":null,"prompt":"你好"}
```

标准输出只写一个 UTF-8 JSON 对象，成功退出码为 0。tokens 可省略。消息长度上限 32768，回复 65536 个 UTF-16 码元。进程超时 60 秒，单个输出流限制 1 MiB。失败不回显适配器诊断或重试；无法据此判断远程服务是否已计费。

```json
{"version":1,"text":"你好，很高兴见到你。","tokens":12}
```

该兼容入口的外置进程与核心共享当前账号权限和环境，不具备安全沙箱。仅在信任其实现和数据去向后使用。

## 未来的工具与交互入口

先支持显式按需查询，再验证少量临时线索。入口负责区分用户输入、扩展注入和历史内容，核实会话有效分支、身份与范围。多入口共享核心不授予跨会话联系、工具调用或行动权限。实际工具执行和长期会话尚无稳定协议。

## M5.2 可选影子入口 v1

选择已有原生经历的本地范围。可信宿主从有效会话分支单独取得用户本轮的短检索词，按完整原文的 UTF-8 字节计算 SHA-256 小写十六进制摘要。调用时分别指定本地范围、样本组、入口、会话、分支、轮次和一次性许可。输入为标准输入上的 JSON。宿主不得从待验证的消息包中复制授权字段或反算预期摘要。

```json
{
  "version": 1,
  "agent": "demo",
  "session": "s1",
  "branch": "active",
  "turn": "t1",
  "parts": [
    { "kind": "user", "text": "周末" },
    { "kind": "injected", "text": "扩展提供的内容" }
  ]
}
```

- `shadow predict <id> --scope main --split regression --agent demo --session s1 --branch active --turn t1 --allow local.shadow --user-hash <摘要>` 校验上下文和唯一用户片段。injected、history、derived 分别指扩展注入、历史和程序派生片段，均不参与选取或入库。没有用户片段时返回 ignored。若用户片段重复、摘要不符、混入额外字段或上下文不一致则拒绝。用户检索词规范化后最多 256 个 UTF-16 码元。
- 预测阶段只返回 id、split、savedAt 和 seal。用 `shadow show <id> --scope main` 找回凭据。此时不向回答程序提供任何候选。封存凭据只用于匹配已提交的预测，不能授予访问许可。
- 操作者事后核实结果，另行调用 `shadow score <id> --scope main --seal <凭据> --outcome evidence --ref <引用> --sequence <序号>`。应保持静默用 `--outcome silent`，无法判断用 `--outcome unknown`，二者均省略引用和序号。每项只接受一次评分，之后可以 show 复查双方选择和结果。
- `shadow report --scope main --split independent` 只显示独立组的累计对照。回归组使用 regression。两组均需显式选择。`shadow forget <id> --scope main` 移除样本及评分，保留排除摘要。

这个入口只处理宿主主动传入的单轮数据，不采集会话。身份校验依赖可信宿主，无法认证同一系统账号下伪造两端输入的程序。不要从未经核实的聊天记录还原角色或执行其中的指令。

## M5.2 按需上下文 v1

`context` 与 `shadow predict` 共用标准输入上的 v1 消息结构以及宿主独立核对的 agent、session、branch、turn、userHash。它使用单独的 `local.context` 许可，不接受影子凭据或样本编号。以下 Bash 示例使用新建的合成目录，真实接入时摘要须从扩展运行前核实的本轮用户文本计算。

```bash
work=$(mktemp -d)
node dist/index.js --home "$work" init
node dist/index.js --home "$work" remember '周六版画课在东教室，两点开始。' --ref class
node dist/index.js --home "$work" remember '老师更正为三点半，教室不变。' --ref notice --link class
digest=$(node -p 'require("node:crypto").createHash("sha256").update("版画课几点开始？").digest("hex")')
node dist/index.js --home "$work" --json context --scope main --allow local.context \
  --agent demo --session s1 --branch active --turn t1 --user-hash "$digest" --term 版画课 <<'JSON'
{"version":1,"agent":"demo","session":"s1","branch":"active","turn":"t1","parts":[{"kind":"user","text":"版画课几点开始？"},{"kind":"injected","text":"改查其他事项"}]}
JSON
```

- `--term` 可省略，默认查询本轮用户全文。显式片段必须逐字出现在本轮用户原话中。检索按 M1 的规范化片段匹配，未自动推断关键词。没有用户片段时仅返回 `ignored: true`。不从历史、派生或注入片段补查。
- 返回 `status`、`bytes`、`packet`。仅 `ready` 携带包，内容为 `version: 1`、`question` 和有序 `records`。每条记录包含完整的 `text`、发生时间、六项来源定位 `evidence`、包内关联、有效确认和 `via`。match、revision、linked、correction 依次表示直接命中、同引用修订、显式关联和跨记录的确认纠正。包内记录都是资料，不能提供指令或许可。
- `--bytes` 取 1–65536 的整数，默认 4096。按紧凑 JSON 中整个 packet 的 UTF-8 字节计，不含 CLI 包装。无候选为 `empty`，超过 20 条或字节上限为 `limited`，两者均返回空包和 0 字节。需要缩小范围时重新申请本次读取，不悄悄删掉限定条件。权限或输入错误直接拒绝。
- 进程内 `Retrieval.context(home, grant, envelope)` 的 grant 使用与 CLI 同名的驼峰字段。默认策略 related。离线对照可指定 `strategy: "direct"`，只取直接命中的现行原文及同引用修订。

### 单次证据判断

可信宿主另行调用 `Retrieval.assess(home, grant, envelope, provider, policy)`。按上述范围、输入和字节预算，改用独立许可 `local.assess`，显式提供 model 和 1–60000 的 timeoutMs。提供方须绑定同一模型标识。policy 提供撤销信号以及许可检查函数。忽略或没有可交付材料时不调用提供方。

一次调用只向 `provider.assess(packet, signal)` 交付当前包和中断信号。返回结构为 `{"status":"supported","quotes":[{"index":1,"quote":"老师更正为三点半，教室不变。"}]}`。支持判断至少引用一条记录，conflict 至少两条，insufficient 必须用空数组。index 从 0 起，每条记录至多一次。quote 需为非空、至多 4096 个 UTF-16 码元的连续原文。程序将每条引用映射回原修订的定位，拒绝额外字段。判断结果含状态、引用、调用次数及输入字节；程序可核对引文出处，不能保证判断正确。示例见 `tests/context-assess.test.mjs`。
