import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runCli } from "@jianzhi/cli";
import { startApplication } from "../dist/app.js";

const base = {
  protocolVersion: 1, id: "sample", name: "示例", version: "1.0.0",
  runtime: "node", entry: "run.mjs", provides: ["model.generate"], permissions: ["model.invoke"],
};

async function fixture(t) {
  const runtime = await startApplication();
  t.after(() => runtime.dispose());
  const root = mkdtempSync(join(tmpdir(), "jianzhi-plugin-"));
  const dir = join(root, "本地包");
  const home = join(root, "data");
  mkdirSync(dir);
  const manifest = patch => writeFileSync(join(dir, "plugin.json"), JSON.stringify({ ...base, ...patch }));
  const run = async (...args) => {
    const lines = [];
    const capture = text => lines.push(text);
    const exit = await runCli(runtime, "test", ["--home", home, "--json", ...args], { log: capture, error: capture });
    assert.equal(lines.length, 1);
    const data = JSON.parse(lines[0]);
    assert.equal(exit, data.ok ? 0 : 1);
    return data;
  };
  const plugin = (...args) => run("plugin", ...args);
  const entry = join(dir, base.entry);
  const marker = join(root, "executed");
  writeFileSync(entry, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "started");`);
  manifest({});
  return { run, plugin, root, dir, home, manifest, entry, marker, runtime };
}

test("organize uses a separate permitted model call, skips unchanged input and rejects invalid output", async t => {
  const { run, plugin, dir, home, entry, marker } = await fixture(t);
  await run("init");
  writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, model: { provider: "fake", id: "model" } }));
  writeFileSync(entry, `import { appendFileSync, readFileSync } from "node:fs";
    const { input } = JSON.parse(readFileSync(0, "utf8"));
    const data = JSON.parse(input.prompt.split("\\n").at(-1));
    appendFileSync(${JSON.stringify(marker)}, JSON.stringify(data.records.map(r => r.ref))+"\\n");
    const {ref, sequence, body} = data.records[0];
    const result = { upsert: [{ id: "plan", title: "安排", points: [
      { kind: "decision", text: body, evidence: [{ ref, sequence }] }
    ] }], retire: [] };
    console.log(JSON.stringify({ version: 1, text: ref === "bad" ? "invalid" : JSON.stringify(result), tokens: 17 }));
  `);
  await plugin("install", dir);
  await plugin("enable", base.id);
  const scope = ["--scope", "test"];
  const args = ["organize", ...scope, "--plugin", base.id, "--allow", "model.invoke"];
  await run("remember", "改到周三", "--ref", "one", ...scope);
  assert.equal((await run(...args.slice(0, -1), "network")).ok, false);
  assert.equal(existsSync(marker), false);
  const first = await run(...args);
  assert.equal(first.status, "saved", JSON.stringify(first));
  assert.equal(first.tokens, 17);
  assert.equal((await run(...args)).status, "unchanged");
  await run("remember", "改到周四", "--ref", "two", ...scope);
  assert.equal((await run(...args)).through, 2);
  const latest = await run("episodes", ...scope);
  assert.equal(latest.entries[0].points[0].text, "改到周四");
  assert.equal((await run("episodes", ...scope, "--revision", "1")).entries[0].points[0].text, "改到周三");
  await run("remember", "临时消息", "--ref", "bad", ...scope);
  assert.equal((await run(...args)).ok, false);
  assert.equal((await run("episodes", ...scope)).through, 2);
  assert.equal(readFileSync(marker, "utf8"), '["one"]\n["two"]\n["bad"]\n');
});

test("local registration is inert and reversible, with an explicit enable switch", async t => {
  const { run, plugin, dir, home, marker, entry } = await fixture(t);
  const preview = await plugin("inspect", dir);
  assert.equal(preview.manifest.id, base.id);
  assert.equal(existsSync(home), false);
  assert.equal((await run("init")).ok, true);
  assert.equal((await run("remember", "测试经历")).ok, true);
  const initial = readFileSync(join(home, "jianzhi.db"));
  assert.deepEqual((await plugin("list")).plugins, []);
  const first = await plugin("install", dir);
  assert.equal(first.enabled, false);
  assert.equal(first.fingerprint, preview.fingerprint);
  assert.equal((await plugin("install", dir)).ok, false);
  const enabled = await plugin("enable", base.id);
  assert.notEqual(enabled.generation, first.generation);
  assert.equal(enabled.enabled, true);
  assert.equal((await plugin("enable", base.id)).generation, enabled.generation);
  assert.equal((await plugin("list")).plugins[0].state, "verified");
  assert.equal((await plugin("uninstall", base.id)).ok, false);
  writeFileSync(entry, "throw Error('changed')");
  assert.equal((await plugin("doctor", base.id)).state, "changed");
  assert.equal((await plugin("disable", base.id)).enabled, false);
  assert.equal((await plugin("enable", base.id)).ok, false);
  assert.equal((await plugin("uninstall", base.id)).installed, false);
  assert.deepEqual((await plugin("list")).plugins, []);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(entry), true);
  assert.deepEqual(readFileSync(join(home, "jianzhi.db")), initial);
});

test("invalid manifests and unsafe paths fail closed; one corrupt registration does not block recall", async t => {
  const { run, plugin, dir, home, manifest, marker } = await fixture(t);
  await run("init");
  for (const patch of [
    { protocolVersion: 2 }, { id: "../escape" }, { id: "local" }, { id: "con" },
    { entry: "../run.mjs" }, { entry: "C:/run.mjs" }, { files: ["missing"] },
    { permissions: [] }, { permissions: ["model.invoke", "unknown"] }, { shell: "example" },
  ]) {
    manifest(patch);
    assert.equal((await plugin("install", dir)).ok, false);
  }
  manifest({});
  assert.equal((await plugin("install", dir)).ok, true);
  const registry = join(home, "plugins", "registry");
  writeFileSync(join(registry, "other.json"), "not-json");
  const items = (await plugin("list")).plugins;
  assert.deepEqual(items.map(p => p.state), ["invalid", "verified"]);
  assert.equal((await plugin("enable", "../sample")).ok, false);
  assert.equal(existsSync(marker), false);
  assert.equal((await run("remember", "原生记录")).ok, true);
  assert.equal((await run("recall", "原生")).records.length, 1);
});

const sdk = JSON.stringify(import.meta.resolve("@jianzhi/sdk"));
const allow = ["--allow", "model.invoke"];
const select = ["--plugin", base.id];
const sync = ["sync", ...select, "--scope", "garden", "--allow", "source.read,experience.submit"];
const capabilities = {
  provides: ["source.experience", "model.generate"],
  permissions: ["model.invoke", "source.read", "experience.submit"],
};

async function setup(t, code, patch = {}) {
  const f = await fixture(t);
  f.manifest(patch);
  writeFileSync(f.entry, code(f));
  await f.run("init");
  assert.equal((await f.plugin("install", f.dir)).ok, true);
  return f;
}

test("only the selected, enabled capability can start, with per-call grants and filtered environment", async t => {
  const { run, plugin, marker } = await setup(t, f => `
    import { serve } from ${sdk};
    import { appendFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(f.marker)}, "1");
    await serve({
      "model.generate": ({prompt, model}) => {
        if (process.env.JIANZHI_TEST_PRIVATE || process.env.JIANZHI_HOME || model !== null) throw Error();
        if (prompt === "fail") throw Error("private failure");
        return { text: prompt.startsWith("Reply with") ? "JIANZHI_OK" : prompt, tokens: 7 };
      },
      "source.experience": ({scope, cursor, options}) => {
        if (scope !== "garden" || options.label !== "薄荷") throw Error();
        return cursor ? null : { version: 1, instance: "a", revision: 1, events: [
          { key: "page", occurredAt: "2026-01-01T00:00:00Z",
            entries: [{ ref: "plant", kind: "event", body: "薄荷发芽" }] }
        ] };
      },
    });
  `, capabilities);
  assert.equal((await run("ask", "test", ...select, ...allow)).ok, false);
  const partial = await plugin("enable", base.id, "--capability", "model.generate");
  assert.deepEqual(partial.enabledCapabilities, ["model.generate"]);
  assert.match((await run(...sync)).error, /未启用/);
  assert.equal((await run("ask", "test", ...select)).ok, false);
  assert.equal((await run("ask", "test", ...select, "--allow", "model.invoke,network")).ok, false);
  assert.equal((await run("ask", "test", ...select, "--adapter", "other", ...allow)).ok, false);
  assert.equal((await run("sync", ...select, "--scope", "garden", ...allow)).ok, false);
  assert.equal((await run("doctor", ...select, ...allow)).ok, true);
  assert.equal(existsSync(marker), false);
  process.env.JIANZHI_TEST_PRIVATE = "do-not-send";
  t.after(() => { delete process.env.JIANZHI_TEST_PRIVATE; });
  assert.equal((await run("ask", "你好", ...select, ...allow)).text, "你好");
  assert.equal((await run("doctor", "--probe", ...select, ...allow)).probe.tokens, 7);
  assert.equal((await run("ask", "test", ...select)).ok, false);
  assert.doesNotMatch((await run("ask", "fail", ...select, ...allow)).error, /private failure/);
  await plugin("enable", base.id, "--capability", "source.experience");
  const options = join(marker, "..", "options.json");
  writeFileSync(options, JSON.stringify({ label: "薄荷" }));
  assert.equal((await run(...sync, "--input", options)).addedRecords, 1);
  assert.equal((await run(...sync, "--input", options)).addedRecords, 0);
  assert.equal(readFileSync(marker, "utf8"), "11111");
  await plugin("disable", base.id);
  await plugin("uninstall", base.id);
  const remembered = await run("recall", "薄荷", "--source", base.id, "--scope", "garden");
  assert.equal(remembered.records[0].body, "薄荷发芽");
  assert.equal((await run("cursor")).cursor, null);
});

test("missing dependencies, malformed output and excess output cannot trigger fallback", async t => {
  const { run, plugin, marker, dir, manifest } = await setup(t, f => `
    import { writeFileSync } from "node:fs";
    writeFileSync(${JSON.stringify(f.marker)}, "yes");
    let request = "";
    for await (const chunk of process.stdin) request += chunk;
    if (JSON.parse(request).input.prompt === "large") console.log("x".repeat(1100000));
    else console.log('{"version":2,"text":"invalid"}');
  `, { requires: ["unknown.service"] });
  await plugin("enable", base.id);
  const [info] = (await plugin("doctor", base.id)).capabilities;
  assert.equal(info.eligible, false);
  assert.deepEqual(info.missing, ["unknown.service"]);
  assert.equal((await run("ask", "test", ...select, ...allow)).ok, false);
  assert.equal(existsSync(marker), false);
  await plugin("disable", base.id);
  await plugin("uninstall", base.id);
  manifest({});
  await plugin("install", dir);
  await plugin("enable", base.id);
  assert.equal((await run("ask", "test", ...select, ...allow)).ok, false);
  assert.equal((await run("ask", "large", ...select, ...allow)).ok, false);
  assert.equal(existsSync(marker), true);
  assert.equal((await run("remember", "继续工作")).ok, true);
});

for (const mode of ["reenable", "dispose", "cursor", "pause-unpause"]) {
  test(`in-flight source response is discarded on ${mode}`, async t => {
    const { run, plugin, marker, runtime, home } = await setup(t, f => `
      import { serve } from ${sdk};
      import { existsSync, writeFileSync } from "node:fs";
      import { setTimeout as delay } from "node:timers/promises";
      await serve({ "source.experience": async () => {
        const marker = ${JSON.stringify(f.marker)};
        writeFileSync(marker, "started");
        for (let i = 0; i < 500 && !existsSync(marker + ".go"); i++) await delay(10);
        return { version: 1, instance: "a", revision: 2, events: [
          { key: "first", occurredAt: "2026-01-01T00:00:00Z", entries: [] },
          { key: "late", occurredAt: "2026-01-02T00:00:00Z", entries: [] }
        ] };
      }});
    `, capabilities);
    await plugin("enable", base.id);
    const pending = run(...sync);
    for (let i = 0; i < 400 && !existsSync(marker); i++) await delay(10);
    assert.equal(existsSync(marker), true);
    if (mode === "dispose") await runtime.dispose();
    if (mode === "reenable") {
      assert.equal((await plugin("disable", base.id)).ok, true);
      assert.equal((await plugin("enable", base.id)).ok, true);
    }
    const route = { source: base.id, scope: "garden" };
    if (mode === "pause-unpause") {
      const privacy = runtime.require("storage").privacy;
      privacy.change(home, route, "pause");
      privacy.change(home, route, "unpause");
    }
    if (mode === "cursor") {
      runtime.require("memory").ingest(home, route, {
        version: 1, instance: "a", revision: 1,
        events: [{ key: "first", occurredAt: "2026-01-01T00:00:00Z", entries: [] }],
      });
    }
    writeFileSync(`${marker}.go`, "");
    const result = await pending;
    assert.equal(result.ok, false);
    if (mode === "reenable") assert.match(result.error, /迟到/);
    const fresh = await startApplication();
    t.after(() => fresh.dispose());
    const cursor = fresh.require("memory").cursor(home, route);
    assert.equal(cursor?.revision ?? null, mode === "cursor" ? 1 : null);
  });
}
