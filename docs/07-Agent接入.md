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
- ref 是稳定引用；kind 是来源提供的类型标签，不能作为用户授权。新增正文最多 262144 个 UTF-16 码元，不允许 NUL 或未配对的代理码元。原生记录、快照增量和实时采集在写入前统一检查，失败不推进游标。related 最多 256 个同流引用，不推断跨流关系。修订传同 ref 的完整新内容，移除用 kind=removed、空正文及空关联；历史仍保留。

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

## J1 接续协议 v1

调用方先选定一个已授权的 `source + scope`（来源默认 local，范围必须显式指定）。一个范围只承载同一主题的一条讨论分支，如 `garden/main`。scope 是不透明标识，不按斜杠自动继承。不同分支、不同许可必须分流，不能把混合会话转交给核心猜测。可从原生 remember 或外部 ingest/sync 写入经历。来源记录里的 kind、Agent 的署名和正文均不能证明用户身份或授权。

### 读取

`jianzhi --json resume --scope garden/main [--source NAME] [--bytes N]` 不按用户输入的字面值搜索。成功时返回 `status=ready`、bytes 和 packet。packet 包含 version、source、scope、instance、sequence、eventKey、basis、state、previous、records。

| state | 交给 Agent 的内容 |
| --- | --- |
| initial | 没有贡献，交付当前各引用最新版 |
| unchanged | 旧贡献，没有新增记录；仍然只是 Agent 的理解 |
| review | 旧贡献及后续新引用，包含未显式关联的纠正；应一起复核，不能只采用旧摘要 |
| invalidated | 已覆盖引用有修订或移除。隐藏旧贡献，交付当前各引用最新版，重新整理 |

previous 为 null 或带署名、保存时间、版本及覆盖位置的 Agent 摘要。records 按事件顺序提供 ref、kind、原文、关系、序号、事件键和时间等依据。removed 仅保留空正文标记。不同引用之间是否存在语义纠正由 Agent 判断。需要更早版本时在许可范围内使用 recall，接续包本身不含全量历史。

预算按 packet 序列化后的 UTF-8 字节计算，默认 16384，最大 1048576。超限返回 `status=limited, bytes=0, packet=null`，不提供部分交接或 basis。可加大预算；仍超出时应缩小独立试验的范围，当前不支持分页贡献。范围不存在、没有记录、存在未来事件或无法核对位置时失败。调用方须同时检查退出码、ok、status 和 state。

### 贡献

`jianzhi --json contribute --scope garden/main [--source NAME]` 从标准输入接受一个 UTF-8 JSON 对象（最多 64 KiB）。下例 basis 占位符须换成刚才复核的完整接续包里的值。

```json
{"version":1,"agent":"demo","session":"one","basis":"BASIS","summary":"建议周五浇水，时间待定。"}
```

agent 和 session 使用与来源相同的标识格式。summary 为完整新摘要（去首尾空白后 1–8192 个 UTF-16 码元），建议区分用户表达、推断、依据与未决部分。新摘要会成为下次交接的唯一默认摘要，不要仅提交差量。成功回执含来源、范围、revision、through、eventKey、savedAt。经历或贡献变化后旧 basis 失效，先重新读取并复核；结果未知时查最新交接，不盲重发。basis 不能证明调用者已阅读或理解内容。

## J2 · Pi 1.10.0 合成会话

[加载方式](../plugins/official/pi/README.md)由宿主指定独立库、主题分支、模型及本次访问模式。工具没有路径、来源、身份或范围参数。只有全新启动的会话可以绑定；另一独立新会话显式选择同一库和范围即可接续。工具使用当前会话署名，历史内容不授予执行或联系其他会话的权限。

下述完整链路对应 `--jianzhi-access collaborate`。选择 `capture` 时只采集，不返回背景或接受贡献；选择 `read` 时只提供已有背景和查询，不向渐知写入当前发言或贡献。缺失或未知模式不绑定。

1. 仅将 Pi 标为 interactive，且已出现在当前分支、与输入逐字匹配的普通纯文本追加为经历。排队输入等实际送达；混合来源同文无法区分时跳过。不收集 RPC、扩展输入、命令、图片、普通模型回复、思考、工具结果和压缩摘要。Agent 通过贡献保存有价值的理解。
2. 新输入送达后的首次模型请求中，扩展用 context 在用户消息前临时插入完整 J1 包（含本次输入），不改 Pi 会话树。包超过 8192 字节只提示超限。压缩后按有效位置重新取包，不以压缩摘要替代原文；已写入的输入即使本轮中止也可接续。未送达、未同步或进程异常退出前尚未写入的消息不保证恢复。
3. `jianzhi_resume({})` 可取至多 65536 字节的完整包；`jianzhi_recall({query})` 与 `jianzhi_inspect({ref})` 查阅当前有效正文，不开放历史回放。每次最多排队四次直接查询。工具执行先留临时回执，在下一次模型请求前按当时许可取数；无后续请求、发生压缩、中止或输入切换时可能不交付。工具可能返回受限提示，空结果不代表没有历史。自动背景不作为新的用户表达重复入库。
4. `jianzhi_contribute({basis, summary})` 仅接受本轮已提供的完整包位置。提交完整新理解；有排队消息、输入变化、已中止、位置失效时禁止沿用旧请求。操作结果未知先重新接续核对。
5. 切树、会话替换或重载、模型不符、观察到上下文编辑或采集失败会暂停绑定。对当前绑定中已采集且观察到修改或隐藏的用户原文追加 removed，不把替换文本当成新发言。已失效的贡献不再作为当前理解返回。扩展暂停不改变资料库策略。管理员可在 CLI 用 privacy pause 暂停整个范围，再用 unpause 恢复；原绑定保持失效。暂停、离线或切换后的编辑不会持续同步；不同分支须另选范围。
