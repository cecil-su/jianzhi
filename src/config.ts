import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";

const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/);
const configSchema = z.strictObject({
  version: z.literal(1),
  model: z.strictObject({ provider: identifier, id: identifier }),
});

export type Config = z.infer<typeof configSchema>;
export const initialConfig: Config = {
  version: 1,
  model: { provider: "openai-codex", id: "gpt-6.2-sol" },
};

export function dataHome(option?: string): string {
  const explicit = option ?? process.env.JIANZHI_HOME;
  if (explicit !== undefined) {
    if (!explicit.trim() || !isAbsolute(explicit)) {
      throw new Error("请为 --home 或 JIANZHI_HOME 指定绝对路径。");
    }
    return resolve(explicit);
  }
  const local = process.env.LOCALAPPDATA;
  return process.platform === "win32" && local && isAbsolute(local)
    ? join(local, "jianzhi")
    : join(homedir(), ".jianzhi");
}

export function loadConfig(home: string): Config {
  try {
    const raw = readFileSync(join(home, "config.json"), "utf8");
    return configSchema.parse(JSON.parse(raw.replace(/^\uFEFF/, "")));
  } catch {
    throw new Error("无法读取 config.json，请检查文件权限、格式和版本。凭据应由 Pi 管理。");
  }
}
