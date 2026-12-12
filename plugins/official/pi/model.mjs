export async function generate({ model, prompt }, Runtime) {
  if (!model?.provider || !model.id) throw new Error("请先指定模型提供方和标识。");
  const { provider, id } = model;
  const signal = AbortSignal.timeout(45_000);
  const runtime = await Runtime.create({ allowModelNetwork: false, modelsPath: null, signal });
  try {
    const target = runtime.getModelOfType("chat", provider, id);
    if (!target || target.provider !== provider || target.id !== id || !runtime.hasConfiguredAuth(provider)) {
      throw new Error("指定模型或认证不可用。");
    }
    const result = await runtime.completeSimple(target, {
      messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
    }, { signal, maxRetries: 0, maxTokens: 2048 });
    const text = result.content.map(part => part.type === "text" ? part.text : "").join("").trim();
    if (result.stopReason !== "stop" || !text) throw new Error("模型回复不完整。");
    return { text, tokens: result.usage.totalTokens };
  } finally {
    await runtime.settleCredentialWrites();
  }
}
