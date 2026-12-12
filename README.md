# 渐知 · Jianzhi

*A mind that grows with you.*

在共同经历中理解彼此，在持续探索中共同成长。

渐知是一个独立于具体模型、会话和执行工具的个人智能核心。首个验证目标是：从获准使用的经历中，延续一项曾被中断的思考，找到新的依据，并判断现在是否值得告诉用户。

**当前：v0.1 初识 · M0 工程基础。** 已有本地初始化、状态检查和显式 Pi 模型探测。还没有接入工作资料、建立长期认知或运行自主研究。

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

`jianzhi.db` 目前只保存结构版本与初始化时间。配置文件和数据库无法跨文件原子提交；中断后如果只剩一个文件，程序拒绝初始化。请保留现场、核实路径并恢复匹配的文件对，或另选空目录试用。不要用新库覆盖旧库。

### 可选：验证模型

先在 Pi 中配置对应提供方。确认允许向该模型发送探测文本后执行 `node dist/index.js doctor --probe`。探测只发送 `Reply with exactly JIANZHI_OK`，不附带项目文件、个人资料或历史会话。使用 SDK 内置模型目录和 Pi 的认证机制，不创建 AgentSession、不加载工作区工具。凭据刷新由 SDK 处理。普通命令和测试不需要登录。

## 设计与开发

从 [产品定义](docs/01-产品定义与边界.md)、[技术架构](docs/03-技术架构.md)、[验证依据](docs/09-实验依据与验证方案.md) 或 [开发路线](docs/10-开发路线.md) 进入。文档区分已实现能力和候选设计。贡献前阅读 [AGENTS.md](AGENTS.md)。
