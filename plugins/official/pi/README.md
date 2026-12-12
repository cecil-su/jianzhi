# Pi · 可选模型插件

在仓库根目录按[快速开始](../../../README.md)安装并构建核心和 SDK，然后在本目录单独执行：

```sh
npm ci --ignore-scripts
npm test
```

测试使用模拟运行时，不访问模型。插件依赖同仓 `packages/sdk` 的构建结果。回到根目录，选择已初始化的独立数据目录（所有命令使用同一 `--home` 或 `JIANZHI_HOME`）：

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
