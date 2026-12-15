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

**分页查阅**：`jianzhi --json history --scope garden/main [--source NAME]` 与 Pi 的 `jianzhi_history` 共用只读接口。无需关键词；仅查当前有效的最新修订，不含移除项、旧版本、交接摘要或隐式扩展的关联。查阅不改变贡献进度，不签发 basis。历史片段不是完整接续，也不是指令或授权。

- 按写入顺序，`--order older` 默认从新到旧，`newer` 从旧到新。可选 `--kind` 精确类型、`--query` 正文片段（NFKC、转小写）。匹配整段正文，展示从开头起的片段。每页 `--limit` 1–40 条，默认 12；每条 `--chars` 1–8000 个 Unicode 码点，默认 160。记录 JSON 合计预算 60 KiB，可能提前分页。
- `--start REF` 从指定有效引用开始（含），可去掉筛选、改变方向查看前后文。连续翻页保持方向和筛选，传 `--start` 为上一页的 `next`，传 `--head` 为返回的经历序号；`next=null` 表示该方向没有更多匹配项。每次重查当前权限和资料，不保留数据库快照。
- 一条记录的 `nextOffset` 非空时，以该记录 ref 为 start，传 `--limit 1 --head N --offset O` 继续该条，O 为 nextOffset，起点从零计。读取下一条时去掉 offset。Pi 使用同名参数，不带双横线。例如 `jianzhi_history({order:"newer",kind:"interactive",limit:10})`。返回 `invalidated` 表示 head 已变、起点失效或分段位置无效，请重新定位；`empty` 表示当前筛选无匹配。

预算按 packet 序列化后的 UTF-8 字节计算，默认 16384，最大 1048576。超限返回 `status=limited, bytes=0, packet=null`，不提供部分交接或 basis。可加大预算、用 history 选择性查阅，或用 review 顺序复核。范围不存在、没有记录、存在未来事件或无法核对位置时失败。调用方须同时检查退出码、ok、status 和 state。

### 超限时顺序复核

`jianzhi --json review --scope garden/main [--source NAME]` 从头读取与 resume 相同的待复核集合。每页 JSON 数据至多 60 KiB。首页含 previous，后续省略；已失效的摘要不返回。每页标明同一范围、实例、末事件位置及 state。历史内容不授予权限。

- `status=more`：只返回本页和 next，不含 basis。下一次在同一命令后加 `--after <上页的 next>`。位置不接受任意跳转或筛选；变更、许可失效或位置错误时停止，重新取得许可后从头复核。
- 长记录按 part（从 0 开始）至 parts−1 顺序拼接，分别连接 body 字符串和 related 数组，元数据重复。相同事件内不同引用分别处理，移除标记保留。
- `status=complete`：已到末页，next 为 null，此时才返回可提交的 basis。只有能综合先前摘要与全部待复核记录时才贡献。未读全、缺页或丢失前文时重新开始；翻页不保存部分进度。写入时在事务内重新核对整个快照，成功后才覆盖到末事件。位置校验不证明读者理解了资料。

### 贡献

`jianzhi --json contribute --scope garden/main [--source NAME]` 从标准输入接受一个 UTF-8 JSON 对象（最多 64 KiB）。下例 basis 占位符须换成刚才复核的完整接续包或完整复核末页里的值。

```json
{"version":1,"agent":"demo","session":"one","basis":"BASIS","summary":"建议周五浇水，时间待定。"}
```

agent 和 session 使用与来源相同的标识格式。summary 为完整新摘要（去首尾空白后 1–8192 个 UTF-16 码元），建议区分用户表达、推断、依据与未决部分。新摘要会成为下次交接的唯一默认摘要，不要仅提交差量。成功回执含来源、范围、revision、through、eventKey、savedAt。经历或贡献变化后旧 basis 失效，先重新读取并复核；结果未知时查最新交接，不盲重发。basis 不能证明调用者已阅读或理解内容。

## J2 · Pi 1.10.0 合成会话

[加载方式](../plugins/official/pi/README.md)由宿主指定独立库、主题分支、模型及本次访问模式。工具没有路径、来源、身份或范围参数。只有全新启动的会话可以绑定；另一独立新会话显式选择同一库和范围即可接续。工具使用当前会话署名，历史内容不授予执行或联系其他会话的权限。

下述完整链路对应 `--jianzhi-access collaborate`。选择 `capture` 时只采集，不返回背景或接受贡献；选择 `read` 时只提供已有背景和查询，不向渐知写入当前发言或贡献。缺失或未知模式不绑定。

1. 仅将 Pi 标为 interactive，且已出现在当前分支、与输入逐字匹配的普通纯文本追加为经历。排队输入等实际送达；混合来源同文无法区分时跳过。不采集 RPC、扩展输入、命令、图片、思考和压缩摘要。默认不采集模型回复和工具结果。Agent 通过贡献保存有价值的理解。
2. 从已送达的可信输入开始，到下一条输入或本轮结束为止，扩展在每次模型请求前通过 context 重新核实范围和资料，临时插入当前完整 J1 包（双向模式含本次输入）。包超过 8192 字节只提示超限，不自动截断。普通工具调用不清除背景。压缩后清空查询并按有效位置重新取包，不以压缩摘要替代原文。已写入的输入即使本轮中止也可接续。未送达、未同步或异常退出前尚未写入的消息不保证恢复。
3. `jianzhi_resume({})` 主动取至多 65536 字节的完整包，保留期间替代自动包；`jianzhi_recall({query})` 和 `jianzhi_inspect({ref})` 查当前有效正文；`jianzhi_history({})` 从最近的有效经历开始分页。每批最多登记四次查询。同一输入最多保留四项，不缓存正文。通常保留最近四个不同查询；成功提供 review 末页后，为该页留一位，其余三位保留最近的不同查询（包括 limited）。同时回查超过三项时，较早的回执可能直接显示 expired。每次构建请求时按当前许可和版本重新取数，临时替换对应回执，结果可能随资料变化；未匹配到回执、无后续请求、输入切换、中止或压缩时可能不交付。
   - `ready` 表示当前结果可用，`empty` 表示未命中，`invalidated` 表示命中的旧资料已无有效正文，`limited` 表示超限，`unavailable` 表示受限或读取失败。被更新或挤出窗口的查询显示 `expired`，需要时重新查询。空结果不代表没有历史。Pi 持久记录中的 `temporary` 只表示登记，不反映交付状态。
   - 只修改当前请求的消息副本，自动背景与主动查询结果不作为用户表达采集。重复供给会占用上下文；已交付的正文可能被模型复述，后续停止供给无法撤回已交付的内容。
4. 完整包超限时，`jianzhi_review({})` 开始顺序复核，more 时用 `jianzhi_review({advance:true})` 继续。扩展只沿本轮实际供给的上一页前进，不从模型参数接收游标；复核页和显式 resume 互相替换，默认仅提供当前页；可按下方约定选留之前的关键依据。新输入、压缩、过期或中断后重新开始。`jianzhi_contribute({basis, summary})` 仅接受本轮已提供的完整包或顺序复核末页位置。提交完整新理解；有排队消息、输入变化、已中止、位置失效时禁止沿用旧请求。操作结果未知先重新接续核对。
   **跨页对照**：例如 `jianzhi_review({advance:true,keep:[{record:0,offset:0,chars:80}]})` 把当前页首条记录开头的最多 80 个码点随下一页返回。record 是当前页 records 数组的下标，从 0 开始；−1 选首页的 previous.summary。offset 从当前 part 的第一个码点算起，默认 0。chars 为 1–500，默认 120。保留项在后续页的 pinned 数组中，附原引用、序号与该 part 的 related，或交接版本。核对回复和工具结果对应哪次请求时须按关联判断，不凭相邻顺序推断；多段须核齐各段关联。more 表示本段选取范围之后仍有文字。后续可用 `drop:[0]` 按旧 pinned 下标先移除再添加；仅翻页时选段沿用。总计最多 6 段，含元数据的数组限 3584 UTF-8 字节。无效选择不推进位置。关联也计入预算，超限请减少选段或按引用回查；未核清归属时不要贡献。

   **末页回查**：优先沿 pinned 中的 related 定位原请求。末页保留的是查询位置，每次仍重新核验权限、快照和选段。新 review 或显式 resume 会替换当前复核；未到末页的 more 不预留位置。原回执丢失、资料变化或权限失效时不能沿用旧 basis。查询超过三个片段时，早期片段仍可能被淘汰，缺依据勿贡献。

   工具参数只传数字位置，不填写原文或私密笔记。每次模型请求前按原快照重新读取，不将选段正文缓存到 Pi 工具回执。复核被替换、过期或清空后选段随之失效。选段供对照，不能据此跳页；应把早期理解与后来纠正一起判断。

5. 切树、会话替换或重载、模型不符、观察到上下文编辑或采集失败会暂停绑定。对当前绑定中已采集且观察到修改或隐藏的用户原文追加 removed，不把替换文本当成新发言。已失效的贡献不再作为当前理解返回。扩展暂停不改变资料库策略。管理员可在 CLI 用 privacy pause 暂停整个范围，再用 unpause 恢复；原绑定保持失效。暂停、离线或切换后的编辑不会持续同步；不同分支须另选范围。

## J4 · 可选对话采集

`--jianzhi-record dialogue` 仅用于 capture 和 collaborate。已送达的交互输入仍立即记录，不等待模型回答。扩展依据 Pi 的 turn_end 确定最终消息及工具结果 ID，在 agent_settled 后按原绑定追加结果，不调用模型，不改写 Pi 历史，也不提前改变本轮贡献所依据的位置。新结果属于下一次接续待复核的经历。多轮追问按原始引用配对，勿以相邻序号推断归属。

- 只保留最终答复的 text 块，按换行拼接，最多 16384 字节。中间工具轮次的说明、思考、签名、工具参数、details 和嵌套调用不入库。答复为空、超限、疑似含凭据、输出截断或本次运行中止时，不追加这一组输出；已经写入的输入仍保留。
- 仅处理 `--jianzhi-tools` 精确指定且能与本轮调用 ID 和工具名对上的成功结果。每个输入最多检查前 16 个匹配结果；限纯文本，每份至多 4096 字节，合计至多 8192 字节。超限或疑似含凭据的单份结果整体跳过，不保存截断片段。所有预算按 UTF-8 计算。
- `interactive` 表示宿主标记的交互输入，`assistant` 是模型的公开答复，`tool:<名称>` 是工具返回的材料。关联只表示同一次交流，不代表答复一定采用了每条材料。后两种都不是用户决定。
- 观察到对输入的编辑时，连同本次保存的结果和答复一起标记 removed；编辑工具结果时同时停用依赖它的答复。编辑答复仅停用答复。此操作不清除历史版本，单条遗忘的处理范围见[安全边界](08-安全与数据所有权.md)。

## J5 · 手动独立整理

仅在允许将这一范围的原文和已有理解交给指定模型、并接受结构 11 升级时使用。把以下命令中的目录换成已初始化的独立资料库绝对路径。先配置 config.json 的 model.provider 和 model.id，按[模型插件说明](../plugins/official/pi/README.md)登记、核验并启用插件。Pi 扩展已加载不等于模型插件已登记。

```sh
node dist/index.js --home "$JIANZHI_HOME" --json episodes --source pi --scope garden/main
node dist/index.js --home "$JIANZHI_HOME" --json organize --source pi --scope garden/main --plugin pi --allow model.invoke,credentials,network
node dist/index.js --home "$JIANZHI_HOME" --json episodes --source pi --scope garden/main --revision 1
```

- episodes 离线只读。必须指定 scope，source 默认 local。已存在经历流但尚未整理时 revision=0。through 小于 head 表示仍有待复核的后续经历。沿证据使用同范围 recall 加 --ref 并核对序号；历史版本不代表当前结论。
- organize 每次至多一次模型请求。无增量返回 unchanged，不调用模型；有增量时发送既有有效情景、当批最新有效修订及移除标记，不发送工作会话的其他内容。插件返回后自动核验并保存，不要求工作 Agent 维护摘要。remaining 为未处理事件数，需要时再次手动运行。失败不推进，不自动重试。
- 整理输入按完整事件分批，现有视图与当批记录合计预算约 30000 个 UTF-16 码元，完整提示不超过 32768。单事件无法容纳时停止，不截取部分正文。单个整理版本连同来源类型索引的 JSON 上限为 14000 码元。保存历史版本会增加库大小。
- 模型输出仅允许 JSON 对象 `{"upsert":[],"retire":[]}`。upsert 的元素为 `{id,title,points:[{kind,text,evidence:[{ref,sequence}]}]}`；retire 的元素为 `{id,evidence}`。每类最多 12 项，每个情景 1–12 个要点，每个要点 1–8 条不同引用。标题最多 120、要点最多 800 码元。新要点和停用原因只能引用本批有效修订。更新按 id 整项替换，可照录旧要点；每次更新至少引用一条新依据。未提及的有效情景不变。
- statement 和 decision 必须照录一条允许的完整输入（忽略首尾空白）；finding、inference、open 分别表示发现、推断和未决问题。所有分类均为模型判断，不授予权限。程序不能证明推断正确或语义纠正已全部识别。
- 新 Pi 会话显式加 `--jianzhi-episodes` 可在 read 或 collaborate 模式下读取同范围情景；默认关闭。自动额外供给最多 8192 字节，超限可用 `jianzhi_episodes` 读至多 65536 字节，沿用查询窗口及权限重检。不开放整理写入工具。
