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
