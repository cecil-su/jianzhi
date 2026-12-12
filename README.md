# 渐知 · Jianzhi

*A mind that grows with you.*

在共同经历中理解彼此，在持续探索中共同成长。

渐知是一个独立于具体模型、会话和执行工具的个人智能核心。首个验证目标是：从获准使用的经历中，延续一项曾被中断的思考，找到新的依据，并判断现在是否值得告诉用户。

**当前：v0.1 初识 · M1 记忆原型。** 支持按单个任务同步 Steward 资料，在本地按时间、原文和明确引用回忆。已用隔离合成资料验证；真实工作资料的召回效果、长期认知和自主研究待验证。

## 本地运行

使用 Node.js 26.13.1（见 `.node-version`）和 npm 11。安装工程自身依赖，不依赖其他项目的 node_modules。不要从 npm 安装同名的 `jianzhi` 包。

```sh
npm ci --ignore-scripts
npm test
npm start -- init
npm start -- status
npm start -- doctor
```

`npm test` 会先编译。单独构建用 `npm run build`。使用 `node dist/index.js` 直接运行相同入口；机器读取时加 `--json`，检查进程退出码。所有命令可用 `--help` 查看参数。

| 命令 | 行为 |
| --- | --- |
| `init` | 在新目录创建配置和 SQLite 库；对已初始化目录只做校验 |
| `status` | 离线、只读，检查配置、库身份和迁移版本 |
| `sync --steward <绝对路径> --task <编号>` | 通过 taskctl 只读获取单个任务，在渐知本地持久化 |
| `recall <关键词或引用> --task <编号> [--at <时间>]` | 离线回忆；未指定时间时使用最近同步的本地记录 |
| `doctor` | 另执行 SQLite quick_check |
| `doctor --probe` | 另用 Pi SDK 发送一条固定测试消息，可能消耗模型额度 |

### 数据目录

优先顺序：`--home <绝对路径>` → `JIANZHI_HOME` → Windows 的 `%LOCALAPPDATA%/jianzhi`，其他环境或缺少该变量时为 `~/.jianzhi`。个人数据请放在仓库之外；试用时另选空目录。PowerShell 示例：

```powershell
$env:JIANZHI_HOME = Join-Path $env:TEMP 'jianzhi-sandbox'
node dist/index.js init --json
node dist/index.js status
```

`config.json` 只接受版本和模型标识。不要填入密钥。初始值如下：

```json
{
  "version": 1,
  "model": { "provider": "openai-codex", "id": "gpt-6.2-sol" }
}
```

`jianzhi.db` 保存结构版本、来源游标、经历及索引；第一次成功同步时会将旧版 M0 空库升级为结构版本 2。配置文件和数据库无法跨文件原子提交；中断后如果只剩一个文件，程序拒绝初始化。请保留现场、核实路径并恢复匹配的文件对，或另选空目录试用。不要用新库覆盖旧库。

### 试用记忆

使用可从 PATH 调用的可信 `taskctl`（JSON 协议 3，支持 `task work` 和 `task audit`）。只用明确允许读取**整项历史**并持久保存的脱敏测试库，按实际情况替换示例路径、任务编号、Note 编号和时间。先初始化独立的渐知目录。

```powershell
node dist/index.js sync --steward 'D:\sandbox\example.db' --task 1
node dist/index.js recall '周报' --task 1
node dist/index.js recall 'note:1' --task 1 --at '2026-01-01T08:30:00+08:00' --json
```

同步不修改 Steward，回忆不访问来源，均不调用模型。一个渐知目录绑定一个来源库。换来源另选目录。请区分结果中的原文命中、同项修订、明确关联和同任务背景；背景可能涉及不同事项。时间回放使用来源当时可见的记录，不复原当时模型的知识。

**存储边界**：正文和检索索引在本地明文保存。上游删除不会同步清除既有副本。当前没有逐条遗忘机制，停用时请隔离整个试用目录并按数据保留要求处理副本。详见[接入合同](docs/07-Agent接入.md)和[安全边界](docs/08-安全与数据所有权.md)。

### 可选：验证模型

先在 Pi 中配置对应提供方。确认允许向该模型发送探测文本后执行 `node dist/index.js doctor --probe`。探测只发送 `Reply with exactly JIANZHI_OK`，不附带项目文件、个人资料或历史会话。使用 SDK 内置模型目录和 Pi 的认证机制，不创建 AgentSession、不加载工作区工具。凭据刷新由 SDK 处理。普通命令和测试不需要登录。

## 设计与开发

从 [产品定义](docs/01-产品定义与边界.md)、[技术架构](docs/03-技术架构.md)、[验证依据](docs/09-实验依据与验证方案.md) 或 [开发路线](docs/10-开发路线.md) 进入。文档区分已实现能力和候选设计。贡献前阅读 [AGENTS.md](AGENTS.md)。
