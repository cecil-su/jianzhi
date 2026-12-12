import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initialConfig, loadConfig } from "../config.js";

const applicationId = 0x4a5a4849; // JZHI
const schemaVersion = 1;

function verify(db: DatabaseSync) {
  const id = db.prepare("PRAGMA application_id").get()?.application_id;
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (id !== applicationId || version !== schemaVersion) {
    throw new Error("数据库身份或版本不兼容，请核对数据目录和应用版本。");
  }
  const row = db.prepare("SELECT applied_at FROM schema_migrations WHERE version = ?").get(schemaVersion);
  if (typeof row?.applied_at !== "string") throw new Error("数据库缺少有效迁移记录。");
  return { schemaVersion, initializedAt: row.applied_at };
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
      INSERT INTO schema_migrations VALUES (${schemaVersion}, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
      PRAGMA user_version = ${schemaVersion};
      COMMIT;
    `);
  } finally {
    db.close();
  }
  writeFileSync(config, `${JSON.stringify(initialConfig, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return { created: true, ...status(home) };
}
