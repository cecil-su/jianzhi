// Version 3 descends from the empty v1 base. The v2 prototype has
// incompatible identity semantics and must never be upgraded implicitly.
export const memorySchema = `
  CREATE TABLE streams (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    scope TEXT NOT NULL,
    instance TEXT NOT NULL,
    revision INTEGER NOT NULL,
    sequence INTEGER NOT NULL,
    digest TEXT NOT NULL,
    UNIQUE(source,scope)
  ) STRICT;

  CREATE TABLE events (
    stream_id INTEGER NOT NULL REFERENCES streams(id),
    sequence INTEGER NOT NULL,
    event_key TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    visible_at TEXT NOT NULL,
    learned_at TEXT NOT NULL,
    PRIMARY KEY(stream_id,sequence),
    UNIQUE(stream_id,event_key)
  ) STRICT;

  CREATE TABLE records (
    id INTEGER PRIMARY KEY,
    stream_id INTEGER NOT NULL,
    sequence INTEGER NOT NULL,
    ref TEXT NOT NULL,
    kind TEXT NOT NULL,
    body TEXT NOT NULL,
    related TEXT NOT NULL CHECK(json_valid(related)),
    UNIQUE(stream_id,ref,sequence),
    FOREIGN KEY(stream_id,sequence) REFERENCES events(stream_id,sequence)
  ) STRICT;

  CREATE VIRTUAL TABLE records_fts USING fts5(terms, tokenize='unicode61');
  INSERT INTO schema_migrations VALUES (3, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  PRAGMA user_version = 3;
`;

// Lazy upgrade. Read-only access and M1 writes keep v3 intact.
export const revisionTables = { mind_revisions: 4, focus_revisions: 5, think_runs: 6, shadow_revisions: 8 } as const;
export type RevisionTable = keyof typeof revisionTables;

export function revisionSchema(from: number, target: RevisionTable) {
  // Privacy v7 creates a per-database identity and must run before v8.
  if (from < 7 && target === "shadow_revisions") throw new Error("影子评估需要先初始化排除记录。");
  return Object.entries(revisionTables)
    .filter(([, version]) => from < version && version <= revisionTables[target])
    .map(([table, version]) => `
  CREATE TABLE ${table} (
    stream_id INTEGER NOT NULL REFERENCES streams(id),
    topic TEXT NOT NULL,
    version INTEGER NOT NULL CHECK(version>0),
    saved_at TEXT NOT NULL,
    content TEXT NOT NULL CHECK(json_valid(content)),
    PRIMARY KEY(stream_id,topic,version)
  ) STRICT;
  INSERT INTO schema_migrations VALUES (${version}, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  PRAGMA user_version = ${version};
`).join("");
}

// Snapshot files must fail ordinary open even if copied next to a config.
export const privacySchema = `
  CREATE TABLE protection (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    identity TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('live','snapshot')),
    seal TEXT NOT NULL
  ) STRICT;
  CREATE TABLE exclusions (
    route TEXT NOT NULL,
    kind TEXT NOT NULL,
    token TEXT NOT NULL,
    PRIMARY KEY(route,kind,token)
  ) STRICT;
  CREATE TABLE backups (digest TEXT PRIMARY KEY) STRICT;
  INSERT INTO schema_migrations VALUES (7, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  PRAGMA user_version = 7;
`;
