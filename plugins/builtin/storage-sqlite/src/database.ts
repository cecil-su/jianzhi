import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initialConfig, loadConfig } from "@jianzhi/kernel";
import { memorySchema } from "./schema.js";
import { continuityVersion, episodeVersion, privacyVersion, verifyPolicy } from "./policy.js";

const applicationId = 0x4a5a4849; // JZHI
const memoryVersion = 3;

export function verify(db: DatabaseSync, mode: "live" | "snapshot" = "live") {
  const id = db.prepare("PRAGMA application_id").get()?.application_id;
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (id === applicationId && version === 2) {
    throw new Error("结构版本 2 的数据需保留原目录，用旧版读取；请另选新目录初始化，勿覆盖原库。");
  }
  if (id !== applicationId || (version !== 1 && version !== memoryVersion && version !== continuityVersion && version !== privacyVersion && version !== episodeVersion)) {
    throw new Error("数据库身份或版本不兼容，请核对数据目录和应用版本。");
  }
  const rows = db.prepare("SELECT version, applied_at FROM schema_migrations ORDER BY version").all();
  const initializedAt = rows[0]?.applied_at;
  const chain = [1, memoryVersion, continuityVersion, privacyVersion, episodeVersion].filter(v => v <= version);
  if (typeof initializedAt !== "string" || rows.length !== chain.length ||
      rows.some((row, i) => row.version !== chain[i] || typeof row.applied_at !== "string")) {
    throw new Error("数据库缺少有效迁移记录。");
  }
  if (version >= privacyVersion) verifyPolicy(db, mode);
  else if (mode === "snapshot") throw new Error("不是受保护的快照。");
  return { schemaVersion: version, initializedAt };
}

export function withMemory<T>(home: string, write: boolean, action: (db: DatabaseSync) => T): T {
  status(home);
  const db = new DatabaseSync(join(home, "jianzhi.db"), { readOnly: !write });
  try {
    if (write) db.exec("PRAGMA secure_delete=ON");
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    const info = verify(db);
    if (info.schemaVersion === 1) {
      if (!write) throw new Error("尚未同步资料，请先执行 remember 或 ingest。");
      db.exec(memorySchema);
    }
    const result = action(db);
    db.exec("COMMIT");
    return result;
  } finally {
    // Closing also rolls back a failed migration or incomplete batch.
    db.close();
  }
}

export function status(home: string, { check = false } = {}) {
  const file = join(home, "jianzhi.db");
  if (!existsSync(file) || !existsSync(join(home, "config.json"))) {
    throw new Error("数据目录未初始化或文件不完整。新目录请运行 jianzhi init。");
  }
  const config = loadConfig(home);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const info = verify(db);
    if (check && db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") {
      throw new Error("SQLite 快速检查未通过，请先保留现场。");
    }
    return { home, ...info, model: config.model };
  } finally {
    db.close();
  }
}

export function initialize(home: string) {
  const file = join(home, "jianzhi.db");
  const config = join(home, "config.json");
  // A lone file may be the surviving half of an existing installation.
  if (existsSync(file) || existsSync(config)) return { created: false, ...status(home) };

  mkdirSync(home, { recursive: true, mode: 0o700 });
  closeSync(openSync(file, "wx", 0o600));
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      BEGIN IMMEDIATE;
      PRAGMA application_id = ${applicationId};
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      ) STRICT;
      INSERT INTO schema_migrations VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
      ${memorySchema}
      COMMIT;
    `);
  } finally {
    db.close();
  }
  writeFileSync(config, `${JSON.stringify(initialConfig, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return { created: true, ...status(home) };
}
