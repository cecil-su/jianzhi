import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { destination, type PrivacyState, type Route } from "@jianzhi/protocol";

// Versions 4–8 belong to a different experimental migration chain.
export const continuityVersion = 9;
export const privacyVersion = 10;
export const episodeVersion = 11;
export const isolation = "无法核实快照或当前保护记录，保持隔离。";

// Use a separate ledger: an Agent must never write into a source snapshot or
// advance the source cursor. Both contribution and privacy upgrades install this ledger.
export function migrate(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE handoffs (
      stream_id INTEGER NOT NULL,
      revision INTEGER NOT NULL CHECK(revision > 0),
      through INTEGER NOT NULL,
      event_key TEXT NOT NULL,
      agent TEXT NOT NULL,
      session TEXT NOT NULL,
      summary TEXT NOT NULL,
      saved_at TEXT NOT NULL,
      PRIMARY KEY(stream_id,revision),
      FOREIGN KEY(stream_id,through) REFERENCES events(stream_id,sequence)
    ) STRICT;
    INSERT INTO schema_migrations VALUES (${continuityVersion}, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
    PRAGMA user_version = ${continuityVersion};
  `);
}

export function version(db: DatabaseSync) {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version);
}

export function upgrade(db: DatabaseSync) {
  if (version(db) >= privacyVersion) return;
  if (version(db) < continuityVersion) migrate(db);
  db.exec(`
    CREATE TABLE protection (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1),
      identity TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('live','snapshot')), seal TEXT NOT NULL
    ) STRICT;
    CREATE TABLE policies (
      route TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('active','paused','revoked','purged')),
      generation TEXT NOT NULL
    ) STRICT;
    CREATE TABLE exclusions (
      route TEXT NOT NULL REFERENCES policies(route), token TEXT NOT NULL, PRIMARY KEY(route,token)
    ) STRICT;
    CREATE TABLE backups (digest TEXT PRIMARY KEY) STRICT;
    INSERT INTO schema_migrations VALUES (${privacyVersion}, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
    PRAGMA user_version = ${privacyVersion};
  `);
  db.prepare("INSERT INTO protection VALUES(1,?,'live','')").run(randomUUID());
  reseal(db);
}

// Integrity check against accidental policy loss, not authentication of the OS account.
function seal(db: DatabaseSync) {
  const hash = createHash("sha256");
  for (const sql of [
    "SELECT identity,mode FROM protection",
    "SELECT route,state,generation FROM policies ORDER BY route",
    "SELECT route,token FROM exclusions ORDER BY route,token",
    "SELECT digest FROM backups ORDER BY digest",
  ]) {
    for (const row of db.prepare(sql).iterate()) hash.update(JSON.stringify(row));
  }
  return hash.digest("hex");
}

export function reseal(db: DatabaseSync) {
  db.prepare("UPDATE protection SET seal=? WHERE singleton=1").run(seal(db));
}

export function verifyPolicy(db: DatabaseSync, mode: "live" | "snapshot") {
  const row = db.prepare("SELECT identity,mode,seal FROM protection WHERE singleton=1").get();
  if (!row || row.mode !== mode || typeof row.identity !== "string" || !row.identity || row.seal !== seal(db)) {
    throw new Error(isolation);
  }
  return row.identity;
}

function digest(...values: string[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export function key(route: Route) {
  if (typeof route.source !== "string" || typeof route.scope !== "string") throw new Error("请明确来源和范围。");
  const { source, scope } = destination(route.source, route.scope);
  return digest(source, scope);
}

export function policy(db: DatabaseSync, route: Route) {
  const id = key(route);
  const row = version(db) >= privacyVersion
    ? db.prepare("SELECT state,generation FROM policies WHERE route=?").get(id) : undefined;
  return { state: (row?.state ?? "active") as PrivacyState, generation: String(row?.generation ?? "initial") };
}

export function authorize(db: DatabaseSync, route: Route) {
  const { state, generation } = policy(db, route);
  if (state === "paused") throw new Error("该来源范围已暂停。");
  if (state !== "active") throw new Error("该来源范围已撤权。");
  if (route.expectedAccess !== undefined && route.expectedAccess !== generation) {
    throw new Error("资料许可或依据已变化，旧请求失效。");
  }
  return generation;
}

export function setState(db: DatabaseSync, route: Route, state: PrivacyState) {
  db.prepare(`INSERT INTO policies VALUES(?,?,?) ON CONFLICT(route)
    DO UPDATE SET state=excluded.state, generation=excluded.generation`).run(key(route), state, randomUUID());
}

export function exclude(db: DatabaseSync, route: Route, ref: string) {
  const id = key(route);
  db.prepare("INSERT OR IGNORE INTO exclusions VALUES(?,?)").run(id, digest(id, ref));
}

export function excluded(db: DatabaseSync, route: Route) {
  const id = key(route);
  const tokens = new Set<string>();
  if (version(db) >= privacyVersion) {
    for (const row of db.prepare("SELECT token FROM exclusions WHERE route=?").iterate(id)) tokens.add(String(row.token));
  }
  return (ref: string) => tokens.size > 0 && tokens.has(digest(id, ref));
}
