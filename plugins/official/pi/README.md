# Pi · 可选接续扩展与模型插件

在仓库根目录按[快速开始](../../../README.md)安装并构建核心和 SDK，然后在本目录单独执行：

```sh
npm ci --ignore-scripts
npm test
```

测试使用 Pi 1.10.0 SDK 和模拟推理，无需账号或外部模型。两个方向分别启用，不能互相代替。

## Pi → 渐知：接续扩展（J2）

在本目录运行 `node --test extension.test.mjs` 即可离线验证。测试通过 Pi 的扩展加载器加载 `extension.mjs`，脚本模型在会话 A 贡献建议，用户随后纠正；会话 B 接续、按关键词及引用查阅，再提交更新。只用合成资料。

宿主需在全新会话启动时显式加载同仓扩展并提供前四个字符串标志。其余为可选设置：

| 标志 | 值 |
| --- | --- |
| `--jianzhi-home` | 已用核心 init 初始化的独立资料库绝对路径，真实试用需单独授权，无默认目录 |
| `--jianzhi-scope` | 一个主题分支，如 `garden/main`，不同分支使用不同值 |
| `--jianzhi-model` | 与当前模型一致的 `provider/id`，须核实实际服务与接收范围 |
| `--jianzhi-access` | `capture` 仅采集、`read` 仅提供历史背景及查询、`collaborate` 采集和查询并允许贡献 |
| `--jianzhi-record` | 默认 `input`，只采集用户输入；`dialogue` 另外采集最终公开答复，仅配合 capture 或 collaborate |
| `--jianzhi-tools` | 可选，仅用于 dialogue，默认空名单。填写获准保留结果的精确工具名，如 `read_batch,check_sample` |
| `--jianzhi-episodes` | 可选开关，向 read 或 collaborate 会话临时提供已有情景和只读 jianzhi_episodes。不会触发整理 |

首次试用请新建独立库，在已有四个必填标志后追加 `--jianzhi-record dialogue`。仅在核准具体输出后再追加例如 `--jianzhi-tools read_batch`，这不会安装或调用工具。名单最多 16 个名称，不支持通配、codemode 或 jianzhi_ 开头的工具。未知模式、只读搭配 dialogue、未启用 dialogue 却传入工具名单均暂停绑定。工具输出和回复可能含第三方资料，避免放开通用文件、终端或联网工具。

使用 SDK 时将扩展绝对路径放入 DefaultResourceLoader 的 additionalExtensionPaths，加载后通过 session.extensionRunner.setFlagValue 设置相应标志（名称省略前导 `--`），再调用 session.bindExtensions。关闭时触发 session_shutdown 并释放会话。可直接参考[测试中的 open](extension.test.mjs)。在独立新会话中选择同一库与范围并授予 read 或 collaborate，可接续已有资料。缺少模式或绑定失败不会自动开放能力。交互界面底部显示绑定模式和范围，辨认无误后再输入项目内容；看到“已暂停”时按未同步处理。

扩展使用已编译的核心，不需要执行 plugin install。在 collaborate 模式下，它会写入当前分支的已送达交互文本，向指定模型临时提供接续背景，开放 `jianzhi_resume`、`jianzhi_review`、`jianzhi_history`、`jianzhi_recall`、`jianzhi_inspect`、`jianzhi_contribute`。首次贡献确保数据库至少为结构 9。切树或编辑等情况暂停绑定。同一输入的普通工具轮次会重新核实并临时提供接续包和最近四个不同查询的结果。新输入、压缩或本轮结束清空查询。Pi 历史可保留回执、参数和模型回复。CLI 的 privacy pause/revoke 可阻止整个范围后续使用，旧绑定在 unpause 后仍然失效。使用条件与限制见[接入合同](../../../docs/07-Agent接入.md)和[安全边界](../../../docs/08-安全与数据所有权.md)。

read 和 collaborate 均支持分页。完整包超限时，用 `jianzhi_history({})` 查看最近的记录，或用 `jianzhi_history({order:"newer",kind:"interactive"})` 查看最早的交互输入。按返回的 next 和 head 翻页，长文可用 nextOffset 分段读取。history 不签发贡献位置，正文只在获准的模型请求中临时提供。启用工具白名单时需包含 `jianzhi_history`。

需要贡献时，完整接续包超限可改用 `jianzhi_review({})`，more 时逐页调用 `jianzhi_review({advance:true})`，直至 complete。工具白名单须开放 jianzhi_review。每页替换上一页，长文按 part 顺序拼接；仅在同一轮内掌握了全部依据、且为 collaborate 模式时才用末页 basis 贡献。到达末页不代表早期正文仍在模型请求中。可用 `jianzhi_recall` 或 `jianzhi_history` 回查具体事实，同时核对末页 basis 仍有效；压缩、资料变化或无法恢复完整依据时从头复核。详见[接入合同](../../../docs/07-Agent接入.md)。

## J5 独立整理

仅在已授权的独立目录中，按下方说明登记并启用模型插件、配置模型，再手动运行 [organize](../../../docs/07-Agent接入.md)。整理请求独立于正在工作的 Pi 会话。保存成功后，新会话按需开启情景读取；引用仍须核对原文、后续更正及实际来源。

## 渐知 → Pi：模型插件

单轮模型插件依赖同仓 `packages/sdk` 的构建结果。回到根目录，选择已初始化的独立数据目录（所有命令使用同一 `--home` 或 `JIANZHI_HOME`）：

```sh
node dist/index.js plugin inspect plugins/official/pi
node dist/index.js plugin install plugins/official/pi
node dist/index.js plugin enable pi
node dist/index.js plugin doctor pi
```

实际推理前在数据目录的 config.json 中明确填写 `model.provider` 和 `model.id`，使用 Pi 已配置的认证。插件没有内置账号或默认模型。模型不存在、标识不符或无认证会停止；不会换到其他模型。

以下两条命令**分别**向指定模型发送一条消息，可能产生费用并更新认证文件。仅在确认数据去向、认证和额度后按需选择执行：

```sh
node dist/index.js doctor --probe --plugin pi --allow model.invoke,credentials,network
node dist/index.js ask "你好" --plugin pi --allow model.invoke,credentials,network
```

一次最多请求 2048 个输出 token，模型调用设置 45 秒超时、不自动重试。插件只提供 model.generate，不读取会话或渐知记忆。禁用用 `plugin disable pi`；卸载登记用 `plugin uninstall pi`。依赖、认证和历史文件单独维护。详见[外部插件协议](../../../docs/12-外部插件.md)。
