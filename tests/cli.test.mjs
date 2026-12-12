import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'jianzhi-测试-'));

function run(home, ...args) {
  const p = spawnSync(process.execPath, [cli, '--json', ...args], {
    encoding: 'utf8', env: { ...process.env, JIANZHI_HOME: home }, timeout: 10000,
  });
  if (p.error) throw p.error;
  const data = JSON.parse(p.status === 0 ? p.stdout : p.stderr);
  assert.equal(p.status, data.ok ? 0 : 1);
  return data;
}

test('status and offline doctor never initialize a missing home', () => {
  const home = join(root, 'missing');
  for (const cmd of ['status', 'doctor']) assert.equal(run(home, cmd).ok, false);
  assert.equal(existsSync(home), false);
  assert.equal(run('relative', 'init').ok, false);
});

test('init is idempotent; --home wins and local checks preserve user settings', () => {
  const home = join(root, 'primary data');
  const other = join(root, 'other');
  const initial = run(other, '--home', home, 'init');
  assert.equal(initial.created, true);
  assert.equal(initial.schemaVersion, 3);
  assert.equal(initial.model, null);
  assert.equal(existsSync(other), false);
  const path = join(home, 'config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.model = { provider: 'example', id: 'unconfigured-model' };
  writeFileSync(path, JSON.stringify(config));
  const before = readFileSync(join(home, 'jianzhi.db'));
  const repeated = run(home, 'init');
  assert.equal(repeated.created, false);
  assert.equal(repeated.initializedAt, initial.initializedAt);
  assert.deepEqual(run(home, 'status').model, config.model);
  assert.equal(run(home, 'doctor').ok, true);
  assert.deepEqual(readFileSync(join(home, 'jianzhi.db')), before);
});

test('partial and invalid configurations fail closed without echoing input', () => {
  const home = join(root, 'invalid');
  assert.equal(run(home, 'init').created, true);
  const path = join(home, 'config.json');
  const bad = '{"version":1,"apiKey":"test-sensitive-value"}';
  writeFileSync(path, bad);
  const result = run(home, 'init');
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.error, /test-sensitive-value/);
  assert.equal(readFileSync(path, 'utf8'), bad);
  const partial = mkdtempSync(join(root, 'partial-'));
  writeFileSync(join(partial, 'config.json'), '{}');
  assert.equal(run(partial, 'init').ok, false);
  assert.equal(existsSync(join(partial, 'jianzhi.db')), false);
});

test('model programs are explicit, replaceable, and receive just one prompt', () => {
  const home = join(root, 'offline');
  run(home, 'init');
  assert.equal(run(home, 'remember', '不要发送的经历', '--ref', 'private').ok, true);
  assert.equal(run(home, 'ask', '消息').ok, false);
  assert.equal(run(home, 'doctor', '--probe').ok, false);
  const program = join(root, 'model fixture.mjs');
  writeFileSync(program, `
    import { readFileSync } from 'node:fs';
    const request = JSON.parse(readFileSync(0, 'utf8'));
    if (request.version !== 1 || request.model !== null ||
        Object.keys(request).length !== 3) throw new Error();
    const text = request.prompt === '消息' ? '收到' : 'JIANZHI_OK';
    console.log(JSON.stringify({version:1, text, tokens:2}));`);
  assert.equal(run(home, 'doctor', '--probe', '--adapter', program).probe.tokens, 2);
  assert.equal(run(home, 'ask', '消息', '--adapter', program).text, '收到');
  assert.deepEqual(run(home, 'recall', '消息').records, []);
  const other = join(root, 'other.mjs');
  writeFileSync(other, 'console.log(JSON.stringify({version:1,text:"不同回复"}))');
  assert.equal(run(home, 'ask', '消息', '--adapter', other).text, '不同回复');
  assert.equal(run(home, 'recall', 'private', '--ref').records[0].body, '不要发送的经历');
  writeFileSync(other, 'throw new Error("sensitive-program-details")');
  const fail = run(home, 'ask', '消息', '--adapter', other);
  assert.equal(fail.ok, false);
  assert.doesNotMatch(fail.error, /sensitive-program-details/);
});

test('do not adopt a foreign database or downgrade a future schema', () => {
  for (const sql of ['PRAGMA application_id = 0', 'PRAGMA user_version = 100']) {
    const home = mkdtempSync(join(root, 'version-'));
    assert.equal(run(home, 'init').ok, true);
    const path = join(home, 'jianzhi.db');
    const db = new DatabaseSync(path);
    db.exec(sql);
    db.close();
    const before = readFileSync(path);
    assert.equal(run(home, 'init').ok, false);
    assert.equal(run(home, 'status').ok, false);
    assert.deepEqual(readFileSync(path), before);
  }
});

test("mind CLI confirms by exact local revision and shows the old and corrected quotes", () => {
  const home = join(root, "mind");
  run(home, "init");
  for (const [i, body] of ["周末做饭", "改为周日做饭"].entries()) {
    run(home, "remember", body, "--ref", "meal");
    const result = run(home, "mind", "confirm", "cook", body, "--ref", "meal",
      "--sequence", String(i + 1), "--expected", String(i));
    assert.equal(result.confirmed, true);
  }
  const { items } = run(home, "mind", "show", "cook");
  assert.deepEqual(items.map(r => [r.state, r.quote]), [["superseded", "周末做饭"], ["confirmed", "改为周日做饭"]]);
  assert.deepEqual(run(home, "mind", "show", "--personal").items, [items[1]]);
  assert.equal(run(home, "mind", "restore", "cook", "1", "--expected", "2").ok, false);
  assert.equal(run(home, "doctor").schemaVersion, 4);
});

test("focus CLI checks activation before closure and preserves a silent archive", () => {
  const home = join(root, "focus");
  run(home, "init");
  const focus = (...args) => run(home, "focus", ...args);
  assert.deepEqual(focus("show").items, []);
  assert.deepEqual(focus("inbox").notices, []);
  run(home, "remember", "只在本轮开启，随后恢复", "--ref", "trial");
  const start = focus("add", "restore", "commitment", "--owner", "测试者", "--condition", "实际开启",
    "--close-when", "核对恢复回执", "--ref", "trial", "--sequence", "1");
  assert.equal(start.next, "verify-condition");
  run(home, "remember", "已开启", "--ref", "opened", "--link", "trial");
  assert.equal(focus("inbox").notices[0].version, 2);
  const trigger = ["restore", "已开启", "--ref", "opened", "--sequence", "2", "--expected", "2"];
  assert.equal(focus("resolve", ...trigger).ok, false);
  assert.equal(focus("activate", ...trigger).next, "verify-outcome");
  run(home, "remember", "已核对恢复", "--ref", "receipt", "--link", "trial");
  const done = focus("resolve", "restore", "已核对恢复", "--ref", "receipt", "--sequence", "3", "--expected", "3");
  assert.equal(done.state, "resolved");
  assert.equal(focus("archive", "restore", "--expected", "4").archived, true);
  assert.deepEqual(focus("inbox").notices, []);
  assert.equal(focus("show", "restore").items[0].quotes.resolution, "已核对恢复");
  assert.equal(run(home, "doctor").schemaVersion, 5);
});

test('manual think compares rounds across processes and only surfaces a useful change', () => {
  const home = join(root, 'think');
  const think = (id, permission = 'local.think', bytes = '8192') =>
    run(home, 'think', '--scope', 'main', '--allow', permission, '--bytes', bytes, '--id', id);
  run(home, 'init');
  run(home, 'remember', '批量处理能缩短等待吗？', '--ref', 'batch');
  run(home, 'remember', '逐条处理：等待 12 分钟', '--ref', 'a', '--link', 'batch');
  run(home, 'remember', '批量处理：等待 6 分钟', '--ref', 'b', '--link', 'batch');
  assert.equal(think('first', 'anything').ok, false);
  assert.equal(think('first', 'local.think', '10').ok, false);
  assert.deepEqual(run(home, 'thoughts', '--scope', 'main').reports, []);
  assert.equal(run(home, 'status').schemaVersion, 3);
  const first = think('first');
  assert.equal(first.run.communication, 'silent');
  assert.equal(first.run.result, undefined);
  assert.equal(first.run.usage.calls, 1);
  run(home, 'remember', '批量处理：等待 15 分钟', '--ref', 'c', '--link', 'batch');
  const second = think('second');
  assert.equal(second.run.communication, 'review');
  assert.equal(second.run.delta.previousId, 'first');
  assert.equal(second.run.delta.reused, true);
  assert.equal(second.run.delta.findingChanged, true);
  assert.equal(second.run.delta.newCounter, true);
  assert.deepEqual(second.run.delta.added, [2]);
  assert.match(second.previousFinding, /6分钟/);
  assert.match(second.run.result.finding, /10\.5分钟/);
  assert.deepEqual(second.run.result.counter, [2]);
  assert.equal(second.records[2], '批量处理：等待 15 分钟');
  assert.equal(second.run.evidence[2].sequence, 4);
  assert.equal(think('third').run, null);
  assert.equal(run(home, 'thoughts', '--scope', 'main').reports.length, 2);
  const [initial] = run(home, 'thoughts', 'first', '--scope', 'main').reports;
  assert.equal(initial.run.result.finding, second.previousFinding);
  assert.equal(initial.records.length, 2);
  assert.equal(run(home, 'doctor').schemaVersion, 6);
});
