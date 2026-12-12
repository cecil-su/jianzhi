import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pruneDerived } from "../plugins/builtin/storage-sqlite/dist/lineage.js";
import { memorySchema, revisionSchema } from "../plugins/builtin/storage-sqlite/dist/schema.js";

const citation = ref => ({ ref });
const clean = { mind: 0, focus: 0, thinking: 0 };
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT);
    ${memorySchema}
    ${revisionSchema(3, "think_runs")}
    INSERT INTO streams VALUES (1,'local','main','local',2,2,''), (2,'local','other','local',2,2,'');
    INSERT INTO events VALUES (1,1,'a','','',''), (1,2,'b','','','');
    INSERT INTO records VALUES (1,1,1,'removed','experience','  Ａ  B  ','["q"]'),
                               (2,1,2,'removed','experience','更正','["q"]');
  `);
  function put(table, topic, data, version = 1, stream = 1) {
    db.prepare(`INSERT INTO ${table} VALUES(?,?,?,'now',?)`).run(stream, topic, version, JSON.stringify(data));
  }
  function ids(table, stream = 1) {
    return db.prepare(`SELECT DISTINCT topic FROM ${table} WHERE stream_id=? ORDER BY topic`)
      .all(stream).map(row => row.topic);
  }
  db.exec("BEGIN");
  return { db, put, ids };
}

test("forgetting cascades through older and newer Mind topics without crossing streams", t => {
  const { db, put, ids } = fixture(t);
  const mind = (id, ref, parent, version, stream) => put("mind_revisions", id,
    { evidence: citation(ref), basedOn: parent && { id: parent, version: 1 } }, version, stream);
  mind("base", "other");
  mind("child", "other", "base");
  mind("leaf", "other", "child");
  mind("child", "other", undefined, 2);
  mind("base", "removed", undefined, 2);
  mind("other", "other");
  mind("base", "removed", undefined, 1, 2);
  const marked = [];
  assert.deepEqual(pruneDerived(db, 1, "removed", (table, id) => marked.push([table, id])),
    { ...clean, mind: 5 });
  assert.deepEqual(marked.sort(), ["base", "child", "leaf"].map(id => ["mind_revisions", id]));
  assert.deepEqual(ids("mind_revisions"), ["other"]);
  assert.deepEqual(ids("mind_revisions", 2), ["base"]);
  assert.deepEqual(pruneDerived(db, 1, "removed"), clean);
});

test("all Focus citation roles remove dependent runs while independent same-origin focuses survive", t => {
  const { db, put, ids } = fixture(t);
  const origin = citation("q");
  for (const role of ["origin", "activation", "progress", "resolution"]) {
    put("focus_revisions", role, { origin, [role]: citation("removed") });
  }
  put("focus_revisions", "progress", { origin, action: "rebind" }, 2);
  put("focus_revisions", "independent", { origin });
  const run = { origin, evidence: [citation("other")] };
  put("think_runs", "withFocus", { ...run, focusId: "progress" });
  put("think_runs", "stillVisible", { ...run, focusId: "independent" });
  put("think_runs", "initial", run);
  put("think_runs", "changed", { ...run, evidence: [citation("removed")] });
  put("think_runs", "changed", { ...run, evidence: [citation("removed")] }, 2);
  put("think_runs", "later", { ...run, delta: { previousId: "changed" } });
  put("think_runs", "direct", { ...run, origin: citation("removed") });
  const marked = [];
  assert.deepEqual(pruneDerived(db, 1, "removed", (...args) => marked.push(args)),
    { mind: 0, focus: 5, thinking: 6 });
  assert.deepEqual(ids("focus_revisions"), ["independent"]);
  assert.deepEqual(ids("think_runs"), ["stillVisible"]);
  assert.deepEqual(marked.filter(([table, id]) => table === "focus_revisions" && id === "progress"),
    [["focus_revisions", "progress", "q"]]);
  assert.equal(marked.length, 9);
});

test("only linked inbox fingerprints are scrubbed and changes follow the caller's transaction", t => {
  const { db, put } = fixture(t);
  const key = text => "link:" + createHash("sha256").update(text).digest("hex");
  const announced = [key("a b"), key("更正"), key("unrelated")];
  const state = { origin: citation("q"), announced, action: "revoke" };
  put("focus_revisions", "linked", { ...state, action: "inbox" });
  put("focus_revisions", "linked", state, 2);
  put("focus_revisions", "unlinked", { ...state, origin: citation("other") });
  const rows = () => db.prepare("SELECT content FROM focus_revisions ORDER BY rowid").all()
    .map(row => JSON.parse(row.content));
  const before = rows();
  db.exec("SAVEPOINT before_forget");
  assert.deepEqual(pruneDerived(db, 1, "removed"), clean);
  const [first, second, untouched] = rows();
  assert.deepEqual(first.announced, [key("unrelated")]);
  assert.deepEqual(second, { ...state, announced: [key("unrelated")] });
  assert.deepEqual(untouched, before[2]);
  db.exec("ROLLBACK TO before_forget");
  assert.deepEqual(rows(), before);
});
