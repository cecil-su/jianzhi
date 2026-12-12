import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempDisposableSync,
  openSync, readSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initialConfig } from "@jianzhi/kernel";
import type { Privacy } from "@jianzhi/protocol";
import { verify, withMemory } from "./database.js";
import { isolation, upgrade, verifyPolicy, version } from "./policy.js";
import { memorySchema } from "./schema.js";
import { omitRevoked, replay } from "./replay.js";

function checksum(file: string) {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(65536);
  const fd = openSync(file, "r");
  try {
    let n;
    while ((n = readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, n));
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

function check(db: DatabaseSync, mode: "live" | "snapshot") {
  if (verify(db, mode).schemaVersion !== 7 ||
      db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get()) throw new Error(isolation);
  db.exec("INSERT INTO records_fts(records_fts) VALUES('integrity-check')");
}

function stage<T>(action: (file: string) => T): T {
  const temp = mkdtempDisposableSync(join(tmpdir(), "jianzhi-stage-"));
  try {
    return action(join(temp.path, "image"));
  } finally {
    temp.remove();
  }
}

function edit(file: string, action: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
    action(db);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

const exclusive = constants.COPYFILE_EXCL;
export const snapshots: Pick<Privacy, "backup" | "restore"> = {
  backup(home, file) {
    if (!isAbsolute(file) || existsSync(file)) throw new Error("备份需要新的绝对文件路径。");
    // Lock out concurrent revocation. The separate reader sees the committed
    // pre-migration schema, so upgrade both copies under the same identity.
    return stage(image => withMemory(home, true, live => {
      const source = new DatabaseSync(join(home, "jianzhi.db"), { readOnly: true });
      try {
        source.prepare("VACUUM INTO ?").run(image);
      } finally {
        source.close();
      }
      upgrade(live);
      check(live, "live");
      chmodSync(image, 0o600);
      edit(image, db => {
        if (version(db) === 1) db.exec(memorySchema);
        upgrade(db);
        db.prepare("UPDATE protection SET identity=?").run(verifyPolicy(live, "live"));
        omitRevoked(db);
        db.exec("DELETE FROM backups; UPDATE protection SET mode='snapshot'");
        check(db, "snapshot");
      });
      const digest = checksum(image);
      live.prepare("INSERT OR IGNORE INTO backups VALUES(?)").run(digest);
      copyFileSync(image, file, exclusive);
      return { digest };
    }));
  },
  restore(home, file, target) {
    if (!isAbsolute(file) || !isAbsolute(target) || existsSync(target)) {
      throw new Error("请指定备份绝对路径和不存在的新目录，不能覆盖原目录。");
    }
    try {
      const result = stage(image => {
        if (!lstatSync(file).isFile()) throw new Error(isolation);
        // Use only the private copy of the verified bytes. Never open a
        // user-supplied database, its journal or a neighbouring WAL directly.
        copyFileSync(file, image, exclusive);
        chmodSync(image, 0o600);
        const digest = checksum(image);
        return withMemory(home, true, live => {
          if (version(live) !== 7 || !live.prepare("SELECT 1 FROM backups WHERE digest=?").get(digest)) {
            throw new Error(isolation);
          }
          check(live, "live");
          let isolatedFocuses = 0;
          edit(image, db => {
            check(db, "snapshot");
            if (verifyPolicy(live, "live") !== verifyPolicy(db, "snapshot")) throw new Error(isolation);
            isolatedFocuses = replay(live, db);
            db.exec("DELETE FROM backups");
            db.prepare("UPDATE protection SET identity=?,mode='live'").run(randomUUID());
            check(db, "live");
          });
          // No user configuration, old plugin registrations or portable
          // authorizations. An interrupted copy has no config and cannot open.
          mkdirSync(target, { mode: 0o700 });
          copyFileSync(image, join(target, "jianzhi.db"), exclusive);
          return { restored: true as const, isolatedFocuses };
        });
      });
      // Activate only after the authority transaction and staging have closed.
      writeFileSync(join(target, "config.json"), JSON.stringify(initialConfig) + "\n", { flag: "wx", mode: 0o600 });
      return result;
    } catch {
      throw new Error(isolation);
    }
  },
};
