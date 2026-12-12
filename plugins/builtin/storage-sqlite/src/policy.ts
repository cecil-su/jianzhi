import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { destination, type Route } from "@jianzhi/protocol";
import { privacySchema, revisionSchema, type RevisionTable } from "./schema.js";

export const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
export const isolation = "无法核实快照或当前排除记录，保持隔离。";

export function version(db: DatabaseSync) {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version);
}

// Detect incomplete exclusions, even if the database passes quick_check.
// This is an integrity check, not authentication against the OS account.
function seal(db: DatabaseSync) {
  const hash = createHash("sha256");
  for (const row of db.prepare("SELECT route,kind,token FROM exclusions ORDER BY route,kind,token").iterate()) {
    hash.update(JSON.stringify([row.route, row.kind, row.token]));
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

export function upgrade(db: DatabaseSync) {
  const from = version(db);
  if (from >= 7) return;
  db.exec(revisionSchema(from, "think_runs") + privacySchema);
  db.prepare("INSERT INTO protection VALUES(1,?,'live',?)").run(randomUUID(), seal(db));
}

type Kind = RevisionTable | "revoke" | "purge" | "ref" | "origin" | "attempt" | "shadow_query" | "shadow_turn";
export function restrictions(db: DatabaseSync, route: Route) {
  if (typeof route?.source !== "string" || typeof route.scope !== "string") {
    throw new Error("请明确指定来源和范围。");
  }
  const { source, scope } = destination(route.source, route.scope);
  const key = digest(JSON.stringify([source, scope]));
  const entries = new Set<string>();
  if (version(db) >= 7) {
    for (const row of db.prepare("SELECT kind,token FROM exclusions WHERE route=?").iterate(key)) {
      entries.add(row.kind + "." + row.token);
    }
  }
  function token(kind: Kind, value: string) {
    return digest(JSON.stringify([key, kind, value]));
  }
  function has(kind: Kind, value = "") {
    return entries.size > 0 && entries.has(kind + "." + token(kind, value));
  }
  function exclude(kind: Kind, value = "") {
    const marker = token(kind, value);
    db.prepare("INSERT OR IGNORE INTO exclusions VALUES(?,?,?)").run(key, kind, marker);
    entries.add(kind + "." + marker);
  }
  return { has, exclude };
}

export type Restrictions = ReturnType<typeof restrictions>;

export function authorize(db: DatabaseSync, route: Route) {
  const policy = restrictions(db, route);
  if (policy.has("revoke") || policy.has("purge")) throw new Error("该来源范围已撤权，不能继续使用。");
  return policy;
}
