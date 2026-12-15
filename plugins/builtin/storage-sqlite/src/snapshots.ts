import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempDisposableSync,
  openSync, readSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initialConfig } from "@jianzhi/kernel";
import type { Privacy } from "@jianzhi/protocol";
import { verify, withMemory } from "./database.js";
import { excluded, isolation, policy, privacyVersion, reseal, setState, upgrade, verifyPolicy, version } from "./policy.js";
import { memorySchema } from "./schema.js";
import { clearEpisodes, episodeHead } from "./episodes.js";
import { erase } from "./privacy.js";

function streams(db: DatabaseSync) {
  return db.prepare("SELECT id,source,scope,instance,sequence FROM streams").all().map(row => ({
    id: Number(row.id), source: String(row.source), scope: String(row.scope),
    instance: String(row.instance), sequence: Number(row.sequence),
  }));
}

function omitRestricted(db: DatabaseSync) {
  let omitted = 0;
  for (const stream of streams(db)) {
    if (policy(db, stream).state === "active") continue;
    erase(db, stream.id, null);
    omitted++;
  }
  return omitted;
}

// Take today's controls from the original authority, never permissions from
// the backup. Even retained scopes require a fresh explicit unpause.
function replay(live: DatabaseSync, db: DatabaseSync) {
  const oldGeneration = new Map(streams(db).map(stream => [stream.id, policy(db, stream).generation]));
  db.exec("DELETE FROM exclusions; DELETE FROM policies; DELETE FROM backups");
  const put = db.prepare("INSERT INTO policies VALUES(?,?,?)");
  for (const row of live.prepare("SELECT route,state FROM policies").iterate()) {
    put.run(row.route!, row.state === "active" ? "paused" : row.state!, randomUUID());
  }
  const block = db.prepare("INSERT INTO exclusions VALUES(?,?)");
  for (const row of live.prepare("SELECT route,token FROM exclusions").iterate()) block.run(row.route!, row.token!);
  let paused = 0;
  for (const stream of streams(db)) {
    const { id, source, scope, instance, sequence } = stream;
    const state = policy(live, stream).state;
    if (state === "revoked" || state === "purged") {
      erase(db, id, null);
      continue;
    }
    const current = live.prepare("SELECT id,instance,sequence FROM streams WHERE source=? AND scope=?").get(source, scope);
    if (current?.id !== id || current.instance !== instance || Number(current.sequence) < sequence) throw new Error(isolation);
    setState(db, stream, "paused");
    const blocked = excluded(db, stream);
    const removed = new Set(live.prepare(`SELECT ref FROM records
      WHERE stream_id=? AND kind='removed' AND sequence>?`).all(id, sequence).map(r => String(r.ref)));
    // Links can predate the record they reference.
    for (const row of db.prepare(`SELECT ref FROM records WHERE stream_id=?
        UNION SELECT value AS ref FROM records,json_each(related) WHERE stream_id=?`).all(id, id)) {
      const ref = String(row.ref);
      if (blocked(ref) || removed.has(ref)) erase(db, id, ref);
    }
    // A later forgotten reference may not be present in the snapshot. Avoid
    // reviving any old summary after a deletion, new evidence or new handoff.
    if (current.sequence !== sequence || policy(live, stream).generation !== oldGeneration.get(id) ||
        lastRevision(db, id) !== lastRevision(live, id)) {
      db.prepare("DELETE FROM handoffs WHERE stream_id=?").run(id);
      clearEpisodes(db, id);
    } else if (episodeHead(db, id) !== episodeHead(live, id)) {
      clearEpisodes(db, id);
    }
    paused++;
  }
  return paused;
}

function lastRevision(db: DatabaseSync, id: number) {
  return db.prepare("SELECT max(revision) AS n FROM handoffs WHERE stream_id=?").get(id)?.n;
}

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
  if (verify(db, mode).schemaVersion < privacyVersion ||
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

// Never publish an image or directory as SQLite's active journal/sidecar.
function newPath(path: string) {
  return isAbsolute(path) && !existsSync(path) && !/^jianzhi\.db-/i.test(basename(path));
}

const exclusive = constants.COPYFILE_EXCL;
export const snapshots: Pick<Privacy, "backup" | "restore"> = {
  backup(home, file) {
    if (!newPath(file)) throw new Error("备份需要新的绝对文件路径。");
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
      let omitted = 0;
      edit(image, db => {
        if (version(db) === 1) db.exec(memorySchema);
        upgrade(db);
        db.prepare("UPDATE protection SET identity=?").run(verifyPolicy(live, "live"));
        omitted = omitRestricted(db);
        db.exec("DELETE FROM backups; UPDATE protection SET mode='snapshot'");
        reseal(db);
        check(db, "snapshot");
      });
      const digest = checksum(image);
      live.prepare("INSERT OR IGNORE INTO backups VALUES(?)").run(digest);
      reseal(live);
      copyFileSync(image, file, exclusive);
      return { digest, omitted };
    }));
  },
  restore(home, file, target) {
    if (!isAbsolute(file) || !newPath(target)) {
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
          if (version(live) < privacyVersion || !live.prepare("SELECT 1 FROM backups WHERE digest=?").get(digest)) {
            throw new Error(isolation);
          }
          check(live, "live");
          let paused = 0;
          edit(image, db => {
            check(db, "snapshot");
            if (verifyPolicy(live, "live") !== verifyPolicy(db, "snapshot")) throw new Error(isolation);
            paused = replay(live, db);
            db.prepare("UPDATE protection SET identity=?,mode='live'").run(randomUUID());
            reseal(db);
            check(db, "live");
          });
          // No user configuration, old plugin registrations or portable
          // authorizations. An interrupted copy has no config and cannot open.
          mkdirSync(target, { mode: 0o700 });
          copyFileSync(image, join(target, "jianzhi.db"), exclusive);
          return { restored: true as const, paused };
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
