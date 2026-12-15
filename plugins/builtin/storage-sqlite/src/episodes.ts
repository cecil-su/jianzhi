import type { EpisodeLedger } from "@jianzhi/protocol";
import type { DatabaseSync } from "node:sqlite";
import { episodeVersion, upgrade, version } from "./policy.js";

export function episodeHead(db: DatabaseSync, id: number) {
  if (version(db) < episodeVersion) return 0;
  return Number(db.prepare("SELECT max(revision) AS n FROM episode_revisions WHERE stream_id=?").get(id)?.n ?? 0);
}

// Derived prose can contain indirect references outside its listed evidence.
// On forgetting, discard the entire stream's ledger including the watermark.
export function clearEpisodes(db: DatabaseSync, id: number) {
  if (version(db) < episodeVersion) return 0;
  return Number(db.prepare("DELETE FROM episode_revisions WHERE stream_id=?").run(id).changes);
}

export function episodeLedger(db: DatabaseSync, id: number, mode: "read" | "write", head: number): EpisodeLedger {
  return {
    read(revision) {
      if (version(db) < episodeVersion) return null;
      const row = db.prepare(`SELECT revision,through,payload FROM episode_revisions
        WHERE stream_id=? AND (? IS NULL OR revision=?) ORDER BY revision DESC LIMIT 1`)
        .get(id, revision ?? null, revision ?? null);
      if (!row) return null;
      const data = JSON.parse(String(row.payload));
      if (data?.revision !== row.revision || data?.through !== row.through) throw new Error("情景版本不一致。");
      return data;
    },
    append(item) {
      if (mode !== "write" || item.through > head || item.revision !== episodeHead(db, id) + 1) {
        throw new Error("情景整理位置无效。");
      }
      if (version(db) < episodeVersion) {
        upgrade(db);
        db.exec(`CREATE TABLE episode_revisions (
          stream_id INTEGER NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
          through INTEGER NOT NULL CHECK(through>0), payload TEXT NOT NULL CHECK(json_valid(payload)),
          PRIMARY KEY(stream_id,revision), UNIQUE(stream_id,through),
          FOREIGN KEY(stream_id,through) REFERENCES events(stream_id,sequence)
        ) STRICT;
        INSERT INTO schema_migrations VALUES (${episodeVersion}, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
        PRAGMA user_version = ${episodeVersion};`);
      }
      db.prepare("INSERT INTO episode_revisions VALUES(?,?,?,?)")
        .run(id, item.revision, item.through, JSON.stringify(item));
    },
  };
}
