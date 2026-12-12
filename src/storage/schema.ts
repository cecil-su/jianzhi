// Versions are append-only. Apply the same migration to fresh and M0 databases.
export const memorySchema = `
  CREATE TABLE steward_cursors (
    task_id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL,
    version INTEGER NOT NULL,
    sequence INTEGER NOT NULL,
    digest TEXT NOT NULL
  ) STRICT;

  CREATE TABLE events (
    task_id INTEGER NOT NULL REFERENCES steward_cursors(task_id),
    sequence INTEGER NOT NULL,
    history_id INTEGER NOT NULL,
    change_type TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    visible_at TEXT NOT NULL,
    learned_at TEXT NOT NULL,
    PRIMARY KEY(task_id, sequence),
    UNIQUE(task_id, history_id)
  ) STRICT;

  CREATE TABLE records (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL,
    sequence INTEGER NOT NULL,
    ref TEXT NOT NULL,
    kind TEXT NOT NULL,
    body TEXT NOT NULL,
    related TEXT NOT NULL CHECK(json_valid(related)),
    UNIQUE(task_id, ref, sequence),
    FOREIGN KEY(task_id, sequence) REFERENCES events(task_id, sequence)
  ) STRICT;

  CREATE VIRTUAL TABLE records_fts USING fts5(terms, tokenize='unicode61');
  INSERT INTO schema_migrations VALUES (2, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  PRAGMA user_version = 2;
`;
