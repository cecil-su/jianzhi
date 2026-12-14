import { spawn } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { type Capability, destination, samePosition, sensitive } from "@jianzhi/protocol";
import { z } from "zod";
import type { Config } from "./config.js";
import type { Runtime } from "./index.js";
import { generate, reply } from "./model.js";
import { selectPlugin, withPluginLock } from "./plugins.js";

interface Selection {
  plugin?: string;
  allow?: string;
  python?: string;
}

function launch(info: ReturnType<typeof selectPlugin>, python: string | undefined,
                capability: Capability, input: object, signal: AbortSignal): Promise<unknown> {
  const { directory, manifest } = info;
  const entry = join(directory, manifest.entry);
  const usePython = manifest.runtime === "python";
  if (usePython && (!python || !isAbsolute(python))) throw new Error("请用 --python 指定可信解释器绝对路径。");
  if (!usePython && python) throw new Error("Node 插件不接受 --python。");

  // Minimize ambient data. A child still runs as the current OS account.
  const env: NodeJS.ProcessEnv = {};
  const keys = ["SystemRoot", "WINDIR", "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL"];
  if (manifest.permissions.includes("process")) keys.push("PATH", "PATHEXT");
  if (manifest.permissions.includes("credentials")) keys.push("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA");
  for (const key of keys) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }

  const limit = (capability === "model.generate" ? 1 : 32) * 1024 * 1024;
  const failure = new Error("插件失败、超时或响应无效。未自动重试，请核对实际结果。");
  const payload = JSON.stringify({ protocolVersion: 1, capability, input });
  const child = spawn(usePython ? String(python) : process.execPath,
    usePython ? ["-I", "-X", "utf8", entry] : ["--", entry], {
      cwd: directory, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    });
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
    function stop() {
      cleanup();
      child.stdin.destroy();
      child.stdout.destroy();
      if (!child.killed && child.pid && child.exitCode === null) child.kill("SIGKILL");
      reject(failure);
    }
    const timer = setTimeout(stop, 60_000);
    signal.addEventListener("abort", stop, { once: true });
    child.on("error", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) return stop();
      chunks.push(chunk);
    });
    child.once("close", code => {
      cleanup();
      if (code !== 0) return reject(failure);
      try {
        resolve(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
      } catch {
        reject(failure);
      }
    });
    child.stdin.end(payload);
  });
}

async function invoke<T>(runtime: Runtime, home: string, options: Selection, capability: Capability,
                         prepare: () => object, accept: (result: unknown) => T): Promise<T> {
  const id = options.plugin;
  if (!id) throw new Error("请用 --plugin 指定已登记的插件。");
  const grants = options.allow?.split(",").map(s => s.trim()) ?? [];
  const select = () => {
    if (runtime.signal.aborted) throw new Error("运行时已停止。");
    return selectPlugin(home, id, capability, grants, runtime.available);
  };
  // Serialize the launch and the commit against enable/disable separately.
  // No database transaction or registration lock spans the external work.
  const { info, pending } = withPluginLock(home, id, () => {
    const info = select();
    return { info, pending: launch(info, options.python, capability, prepare(), runtime.signal) };
  });
  const response = await pending;
  return withPluginLock(home, id, () => {
    const current = select();
    if (current.generation !== info.generation || current.fingerprint !== info.fingerprint ||
        current.directory !== info.directory) {
      throw new Error("插件登记发生变更，迟到结果已丢弃。");
    }
    return accept(response);
  });
}

export function ask(runtime: Runtime, home: string, model: Config["model"], prompt: string,
                    options: Selection & { adapter?: string }) {
  if (sensitive.test(prompt.normalize("NFKC"))) throw new Error("消息疑似含凭据，未发送。");
  if (options.plugin === undefined) {
    if (options.allow || options.python) throw new Error("请指定 --plugin。");
    return generate(options.adapter, model, prompt);
  }
  if (options.adapter !== undefined) throw new Error("--adapter 和 --plugin 只能选择一个。");
  if (!prompt.trim() || prompt.length > 32768) throw new Error("消息需要 1–32768 个字符。");
  return invoke(runtime, home, options, "model.generate", () => ({ version: 1, model, prompt }), raw => {
    const parsed = reply.safeParse(raw);
    if (!parsed.success) throw new Error("模型插件响应不符合协议。");
    return parsed.data;
  });
}

function readOptions(file: string | undefined) {
  if (!file) return {};
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 65536) throw new Error();
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file));
    return z.record(z.string(), z.unknown()).parse(JSON.parse(raw));
  } catch {
    throw new Error("--input 需要不超过 64 KiB 的 UTF-8 JSON 对象文件。");
  }
}

const unchanged = z.strictObject({ version: z.literal(1), unchanged: z.literal(true) });

export function syncSource(runtime: Runtime, home: string, options: Selection & { scope?: string; input?: string }) {
  if (!options.plugin || !options.scope) throw new Error("来源同步需要显式指定 --plugin 和 --scope。");
  const target = destination(options.plugin, options.scope);
  const route = runtime.require("storage").privacy?.bind(home, target) ?? target;
  const memory = runtime.require("memory");
  const cursor = memory.cursor(home, route);
  return invoke(runtime, home, options, "source.experience",
    () => ({ scope: route.scope, cursor, options: readOptions(options.input) }),
    raw => {
      if (unchanged.safeParse(raw).success) {
        const current = memory.cursor(home, route);
        if (!samePosition(cursor, current)) throw new Error("同步期间来源游标已变化，请先核对。");
        if (!current) throw new Error("首次同步必须提供快照。");
        return { ...target, sequence: current.sequence, revision: current.revision, addedEvents: 0, addedRecords: 0 };
      }
      return memory.ingest(home, route, raw, cursor);
    });
}
