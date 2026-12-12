import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { type Capability, capabilitySchema, type Manifest, manifestSchema, pluginId } from "@jianzhi/protocol";
import { z } from "zod";

const registration = z.strictObject({
  format: z.literal(1), directory: z.string().refine(isAbsolute), manifest: manifestSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/), enabled: z.boolean(), generation: z.uuid(),
  enabledCapabilities: z.array(capabilitySchema).max(2).optional(),
}).transform(item => ({
  ...item, enabledCapabilities: item.enabledCapabilities ?? (item.enabled ? item.manifest.provides : []),
})).refine(item => item.enabled === (item.enabledCapabilities.length > 0) &&
  item.enabledCapabilities.every(capability => item.manifest.provides.includes(capability)));
type Registration = z.infer<typeof registration>;

function checkedId(value: string) {
  if (!pluginId.safeParse(value).success) throw new Error("插件 ID 不合法或已保留。");
  return value;
}

function bytes(file: string, limit: number) {
  const info = lstatSync(file);
  if (!info.isFile() || info.size > limit) throw new Error("插件文件类型或大小不合规。");
  return readFileSync(file);
}

function document(data: Buffer) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
}

// Static metadata only. Never import a package or run its installation hooks.
export function inspectPlugin(input: string) {
  try {
    const directory = realpathSync.native(resolve(input));
    const raw = bytes(join(directory, "plugin.json"), 64 * 1024);
    const manifest = manifestSchema.parse(document(raw));
    const hash = createHash("sha256").update(raw);
    for (const path of [manifest.entry, ...manifest.files]) {
      let file = directory;
      for (const part of path.split("/")) {
        file = join(file, part);
        if (lstatSync(file).isSymbolicLink()) throw new Error();
      }
      const data = bytes(file, 8 * 1024 * 1024);
      hash.update(JSON.stringify([path, data.length])).update(data);
    }
    return { directory, manifest, fingerprint: hash.digest("hex") };
  } catch {
    throw new Error("插件检查失败，请核对 plugin.json、协议版本、权限和包内文件。");
  }
}

function registry(home: string, create = false) {
  let dir = home;
  for (const part of ["plugins", "registry"]) {
    dir = join(dir, part);
    if (create && !existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
    if (existsSync(dir) && !lstatSync(dir).isDirectory()) throw new Error("插件登记目录无效。");
  }
  return dir;
}

function load(dir: string, id: string): Registration {
  try {
    const file = join(dir, `${checkedId(id)}.json`);
    const item = registration.parse(document(bytes(file, 128 * 1024)));
    if (item.manifest.id !== id) throw new Error();
    return item;
  } catch {
    throw new Error("插件未安装或登记文件损坏。");
  }
}

function inspectRegistration(item: Registration) {
  let state: "verified" | "changed" | "unavailable";
  try {
    const actual = inspectPlugin(item.directory);
    state = actual.directory === item.directory && actual.fingerprint === item.fingerprint &&
      JSON.stringify(actual.manifest) === JSON.stringify(item.manifest) ? "verified" : "changed";
  } catch {
    state = "unavailable";
  }
  return { ...item, state };
}

export function pluginInfo(home: string, id: string) {
  return inspectRegistration(load(registry(home), id));
}

export function listPlugins(home: string) {
  const dir = registry(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(file => file.endsWith(".json")).sort().map(file => {
    const id = file.slice(0, -5);
    try {
      const { manifest, enabled, enabledCapabilities, state } = pluginInfo(home, id);
      return { id, version: manifest.version, provides: manifest.provides, enabled, enabledCapabilities, state };
    } catch {
      return { id: pluginId.safeParse(id).success ? id : "?", state: "invalid" as const, enabled: false, enabledCapabilities: [], provides: [], version: null };
    }
  });
}

export function withPluginLock<T>(home: string, id: string, action: () => T): T {
  return locked(home, id, action);
}

function permissionsFor(manifest: Manifest, capability: Capability) {
  return manifest.permissions.filter(p => {
    if (p === "model.invoke") return capability === "model.generate";
    if (p === "source.read" || p === "experience.submit") return capability === "source.experience";
    return true;
  });
}

export function checkPlugin(home: string, id: string, available: (capability: string) => boolean) {
  const info = pluginInfo(home, id);
  const capabilities = info.manifest.provides.map(capability => {
    const required = new Set(info.manifest.requires);
    if (capability === "source.experience") {
      required.add("memory.ingest");
      required.add("memory.cursor");
    }
    const missing = [...required].filter(name => !available(name));
    const enabled = info.enabledCapabilities.includes(capability);
    const eligible = enabled && info.state === "verified" && !missing.length;
    return { capability, enabled, permissions: permissionsFor(info.manifest, capability), missing, eligible };
  });
  return { ...info, capabilities };
}

export function selectPlugin(home: string, id: string, capability: Capability, grants: string[],
                             available: (capability: string) => boolean) {
  const info = checkPlugin(home, id, available);
  if (!info.enabled) throw new Error("插件未启用。");
  if (info.state !== "verified") throw new Error("插件文件已变化或不可用。");
  const selected = info.capabilities.find(c => c.capability === capability);
  if (!selected) throw new Error("插件未声明请求的能力。");
  if (!selected.enabled) throw new Error("该插件能力未启用。");
  if (selected.missing.length) throw new Error(`缺少依赖：${selected.missing.join(", ")}`);
  const permissions = new Set<string>(selected.permissions);
  if (grants.some(g => !permissions.has(g)) || [...permissions].some(p => !grants.includes(p))) {
    throw new Error(`需要本次明确许可 --allow ${[...permissions].join(",")}`);
  }
  return info;
}

function locked<T>(home: string, id: string, action: (dir: string, file: string) => T): T {
  checkedId(id);
  const dir = registry(home, true);
  const file = join(dir, `${id}.json`);
  const lock = join(dir, `${id}.lock`);
  try {
    closeSync(openSync(lock, "wx", 0o600));
  } catch {
    throw new Error("插件登记忙或锁不可用。请核对并发操作和目录权限。");
  }
  try {
    return action(dir, file);
  } finally {
    unlinkSync(lock);
  }
}

function save(file: string, item: Registration) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(item), { flag: "wx", mode: 0o600 });
  try {
    renameSync(tmp, file);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
}

export function installPlugin(home: string, directory: string) {
  const bundle = inspectPlugin(directory);
  return locked(home, bundle.manifest.id, (_, file) => {
    if (existsSync(file)) throw new Error("已安装同 ID 插件，拒绝覆盖。");
    const item: Registration = { format: 1, ...bundle, enabled: false, enabledCapabilities: [], generation: randomUUID() };
    save(file, item);
    return item;
  });
}

export function setEnabled(home: string, id: string, enabled: boolean, capability?: string) {
  return locked(home, id, (dir, file) => {
    const item = load(dir, id);
    if (enabled && inspectRegistration(item).state !== "verified") {
      throw new Error("插件文件已变化或不可用，请重新检查并安装。");
    }
    if (capability !== undefined && !item.manifest.provides.some(c => c === capability)) {
      throw new Error("插件未声明该能力。");
    }
    const active = item.manifest.provides.filter(c =>
      capability === undefined || c === capability ? enabled : item.enabledCapabilities.includes(c));
    if (active.join() !== item.enabledCapabilities.join()) {
      item.enabledCapabilities = active;
      item.enabled = active.length > 0;
      item.generation = randomUUID();
      save(file, item);
    }
    return item;
  });
}

export function uninstallPlugin(home: string, id: string) {
  return locked(home, id, (dir, file) => {
    const item = load(dir, id);
    if (item.enabled) throw new Error("请先停用插件。");
    unlinkSync(file);
    return { id, installed: false };
  });
}
