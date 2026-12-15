import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import { startApplication } from "../dist/app.js";

const app = await startApplication();
after(() => app.dispose());
const storage = app.require("storage");
const privacy = storage.privacy;
const { remember, cursor, capture } = app.require("memory");
const { plan, apply, current } = app.require("episodes");
const { resume } = app.require("continuity");
const route = { source: "local", scope: "garden" };
const e = (ref, sequence) => ({ ref, sequence });
const change = (text, evidence, kind = "decision") => ({
  upsert: [{ id: "watering", title: "浇水时间", points: [{ kind, text, evidence }] }], retire: [],
});
function fresh() {
  const home = mkdtempSync(join(tmpdir(), "jianzhi-episodes-"));
  storage.initialize(home);
  remember(home, route.scope, "选周五", "a");
  return home;
}
const save = home => apply(home, route, plan(home, route).basis, "demo", change("选周五", [e("a", 1)]));

test("episode revisions advance independently, reject conflicts and retire with new evidence", () => {
  const home = fresh();
  const first = plan(home, route);
  const before = cursor(home, route);
  const packet = resume(home, route);
  assert.equal(storage.status(home).schemaVersion, 3);
  assert.deepEqual(save(home), { through: 1, revision: 1, remaining: 0, updated: 1, retired: 0 });
  assert.equal(storage.status(home).schemaVersion, 11);
  assert.deepEqual(cursor(home, route), before);
  assert.deepEqual(resume(home, route), packet);
  assert.throws(() => apply(home, route, first.basis, "late", { upsert: [], retire: [] }), /依据已变化/);
  assert.deepEqual(plan(home, route).records, []);
  remember(home, route.scope, "改到周三", "b");
  const next = plan(home, route);
  assert.deepEqual(next.records.map(r => r.body), ["改到周三"]);
  assert.equal(next.entries[0].updated, 1);
  apply(home, route, next.basis, "demo", change("改到周三", [e("b", 2)]));
  assert.equal(current(home, route).entries[0].points[0].text, "改到周三");
  assert.equal(current(home, route, 1).entries[0].points[0].text, "选周五");
  remember(home, route.scope, "取消计划", "c");
  const late = plan(home, route);
  remember(home, route.scope, "临时通知", "d");
  const retire = { upsert: [], retire: [{ id: "watering", evidence: [e("c", 3)] }] };
  assert.throws(() => apply(home, route, late.basis, "late", retire), /依据已变化/);
  apply(home, route, plan(home, route).basis, "demo", retire);
  assert.deepEqual(current(home, route).entries, []);
  assert.deepEqual(current(home, route).retired, retire.retire);
});

test("invalid evidence, unrelated scopes, secrets and model answers cannot become decisions", () => {
  const home = fresh();
  const { basis } = plan(home, route);
  remember(home, "other", "选周五", "a");
  assert.throws(() => apply(home, { ...route, scope: "other" }, basis, "demo", change("选周五", [e("a", 1)])));
  for (const input of [change("选周五", [e("a", 2)]), change("选周五", [e("other", 1)]),
    change("周五", [e("a", 1)]), change("已确定", [e("a", 1)]), change("password=synthetic-secret", [e("a", 1)], "finding"),
    change("选周五", [e("a", 1), e("a", 1)]), { upsert: [], retire: [], through: 999 }]) {
    assert.throws(() => apply(home, route, basis, "demo", input));
  }
  assert.equal(storage.status(home).schemaVersion, 3);
  const pi = { source: "pi", scope: "garden" };
  capture(home, pi, "pi-live-v1", { key: "p1", occurredAt: new Date().toISOString(),
    entries: [{ kind: "assistant", ref: "p1", body: "选周五", related: [] }] });
  const p = plan(home, pi);
  assert.throws(() => apply(home, pi, p.basis, "demo", change("选周五", [e("p1", 1)])), /交互输入/);
  apply(home, pi, p.basis, "demo", change("建议周五", [e("p1", 1)], "inference"));
  assert.deepEqual(current(home, pi).sources, [{ ref: "p1", sequence: 1, kind: "assistant" }]);
  assert.equal(current(home, route).through, 0);
});

test("new source revisions invalidate old understanding before the next run; access and snapshots are rechecked", () => {
  const home = fresh();
  save(home);
  const file = join(home, "before.db");
  privacy.backup(home, file);
  const same = join(home, "same");
  privacy.restore(home, file, same);
  assert.throws(() => current(same, route), /暂停/);
  privacy.change(same, route, "unpause");
  assert.equal(current(same, route).entries.length, 1);
  remember(home, route.scope, "改到周三", "a");
  assert.equal(current(home, route).invalidated, 1);
  assert.doesNotMatch(JSON.stringify(current(home, route, 1)), /周五|浇水时间/);
  const old = plan(home, route);
  privacy.change(home, route, "pause");
  assert.throws(() => current(home, route), /暂停/);
  privacy.change(home, route, "unpause");
  assert.throws(() => apply(home, route, old.basis, "demo", { upsert: [], retire: [] }), /依据已变化/);
  apply(home, route, plan(home, route).basis, "demo", change("改到周三", [e("a", 2)]));
  assert.equal(privacy.forget(home, route, "a", 2).episodeRevisions, 2);
  assert.equal(current(home, route).revision, 0);
  assert.throws(() => current(home, route, 1), /未找到/);
  const target = join(home, "after");
  privacy.restore(home, file, target);
  privacy.change(target, route, "unpause");
  assert.equal(current(target, route).revision, 0);
  assert.deepEqual(plan(target, route).records, []);
  privacy.change(home, route, "revoke");
  assert.throws(() => plan(home, route), /撤权/);
});

test("batch boundaries do not split events or let an oversized source advance", () => {
  const home = fresh();
  remember(home, route.scope, "甲".repeat(19000), "second");
  remember(home, route.scope, "乙".repeat(18000), "third");
  const batch = plan(home, route);
  assert.equal(batch.until, 2);
  assert.equal(apply(home, route, batch.basis, "demo", { upsert: [], retire: [] }).remaining, 1);
  const tail = plan(home, route);
  assert.deepEqual(tail.records.map(r => r.ref), ["third"]);
  apply(home, route, tail.basis, "demo", { upsert: [], retire: [] });
  remember(home, route.scope, "甲".repeat(33000), "large");
  assert.throws(() => plan(home, route), /超出整理预算/);
  assert.equal(current(home, route).through, 3);
});
