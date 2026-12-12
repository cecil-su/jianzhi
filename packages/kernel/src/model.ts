import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { Config } from "./config.js";

export const reply = z.strictObject({
  version: z.literal(1), text: z.string().trim().min(1).max(65536),
  tokens: z.int().nonnegative().optional(),
});

// Only an explicit CLI argument can select executable code. No shell, memory,
// credentials or history in the protocol. A trusted child still has OS access.
export function generate(adapter: string | undefined, model: Config["model"], prompt: string) {
  if (!adapter || !isAbsolute(adapter) || !/\.(?:mjs|js|ts)$/i.test(adapter) ||
      !statSync(adapter, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("请用 --adapter 指定可信 Node 模型程序的绝对路径。");
  }
  if (!prompt.trim() || prompt.length > 32768) throw new Error("消息需要 1–32768 个字符。");
  const result = spawnSync(process.execPath, ["--", adapter], {
    input: JSON.stringify({ version: 1, model, prompt }), shell: false, windowsHide: true,
    timeout: 60_000, maxBuffer: 1024 * 1024, killSignal: "SIGKILL",
  });
  try {
    if (result.status !== 0 || result.error) throw new Error();
    return reply.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.stdout)));
  } catch {
    throw new Error("模型程序失败、超时或响应格式错误。请核对配置和请求状态，未自动重试。");
  }
}
