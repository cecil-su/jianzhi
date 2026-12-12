import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Config } from "../../config.js";

// Only the explicit diagnostic can send this fixed text. No session, files or tools.
export async function probeModel(model: Config["model"]) {
  try {
    return await check(model);
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    // Provider exceptions may contain headers, request bodies or credential paths.
    throw new Error("Pi 探测出错，请检查 SDK、网络、凭据和超时设置。");
  }
}

class ProbeError extends Error {}

async function check({ provider, id }: Config["model"]) {
  const signal = AbortSignal.timeout(45_000);
  const runtime = await ModelRuntime.create({ allowModelNetwork: false, modelsPath: null, signal });
  try {
    const model = runtime.getModelOfType("chat", provider, id);
    if (!model) throw new ProbeError("Pi 内置目录中没有该聊天模型，请核对 provider 和 id。");
    if (!runtime.hasConfiguredAuth(provider)) {
      throw new ProbeError("未找到该提供方的凭据，请在 Pi 中完成登录。");
    }
    const result = await runtime.completeSimple(model, {
      messages: [{ role: "user", content: "Reply with exactly JIANZHI_OK", timestamp: Date.now() }],
    }, { signal, maxRetries: 0, maxTokens: 256 });
    const text = result.content.map(part => part.type === "text" ? part.text : "").join("").trim();
    if (result.stopReason !== "stop" || text !== "JIANZHI_OK") {
      throw new ProbeError("模型未返回预期的探测结果，请核对 Pi 模型可用性、认证和额度。");
    }
    return { provider: result.provider, id: result.model, tokens: result.usage.totalTokens };
  } finally {
    await runtime.settleCredentialWrites();
  }
}
