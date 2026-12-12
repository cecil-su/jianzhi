import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";

const id = z.int().positive();
const time = z.iso.datetime({ offset: true, precision: 3 }).transform(s => new Date(s).toISOString());
const task = z.object({ id, version: id, createdAt: time });
const note = z.object({
  taskId: id, id, createdAt: time, noteType: z.enum(["decision", "progress", "risk"]), text: z.string(),
});
const strings = z.array(z.string());
const checkpoint = z.object({
  taskId: id, id: z.string(), createdAt: time, summary: z.string(), completed: strings,
  decisions: strings, pending: strings, nextStep: z.string(), risks: strings,
});
const audit = z.object({
  task, deletion: z.null(), notes: z.array(note), checkpoints: z.array(checkpoint),
  history: z.array(z.object({
    id, taskId: id, sequence: id, occurredAt: time, changeType: z.string(),
    payload: z.record(z.string(), z.unknown()).nullable(),
  })).nonempty(),
});
export type Audit = z.infer<typeof audit>;
type Header = z.infer<typeof task>;
export interface Source {
  identity: string;
  current(taskId: number): Header;
  snapshot(taskId: number): Audit;
}

function read<T>(file: string, command: "work" | "audit", taskId: number, schema: z.ZodType<T>): T {
  if (!id.safeParse(taskId).success) throw new Error("需要正整数任务编号。");
  const result = spawnSync("taskctl", ["--database", file, "--json", "task", command, String(taskId)], {
    shell: false, windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    if (result.status !== 0 || result.error) throw new Error();
    const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.stdout));
    z.object({ schemaVersion: z.literal(3), ok: z.literal(true) }).parse(raw);
    return schema.parse(raw.data);
  } catch {
    throw new Error(`taskctl task ${command} #${taskId} 读取失败。请检查可执行文件、来源、任务可见性和协议版本。`);
  }
}

export function steward(path: string): Source {
  if (!isAbsolute(path)) throw new Error("--steward 需要指定已有数据库的绝对路径。");
  const file = realpathSync.native(path);
  function identify() {
    const stat = statSync(file, { bigint: true });
    if (!stat.isFile() || !stat.size) throw new Error("来源必须是已有的非空文件。");
    return createHash("sha256").update(JSON.stringify([file, String(stat.dev), String(stat.ino)])).digest("hex");
  }
  const identity = identify();
  function checked<T>(action: () => T) {
    if (identify() !== identity) throw new Error("同步前来源已变化。");
    const result = action();
    if (identify() !== identity) throw new Error("同步时来源已变化。");
    return result;
  }
  return {
    identity,
    current: taskId => checked(() => read(file, "work", taskId, z.object({ task })).task),
    snapshot: taskId => checked(() => read(file, "audit", taskId, audit)),
  };
}
