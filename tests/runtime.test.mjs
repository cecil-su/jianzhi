import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCli } from "@jianzhi/cli";
import { defineComponent, startRuntime } from "@jianzhi/kernel";
import { memory } from "@jianzhi/memory";
import { destination } from "@jianzhi/protocol";
import { retrieval } from "@jianzhi/retrieval";
import { sqlite } from "@jianzhi/storage-sqlite";
import { startApplication } from "../dist/app.js";

// Test-only provider: no database, files, FTS or imports from production storage.
function volatileStorage(onClose) {
  return defineComponent({
    name: "test-map",
    apply(ctx) {
      const homes = new Map();
      const key = route => JSON.stringify([route.source, route.scope]);
      function state(home) {
        const data = homes.get(home);
        if (!data) throw new Error("not initialized");
        return data;
      }
      ctx.effect(() => () => { homes.clear(); onClose(); });
      ctx.provide("storage", {
        initialize(home) {
          const created = !homes.has(home);
          if (created) homes.set(home, {
            streams: new Map(), info: { home, model: null, initializedAt: new Date().toISOString(), schemaVersion: 1 },
          });
          return { created, ...state(home).info };
        },
        status: home => state(home).info,
        cursor: (home, route) => state(home).streams.get(key(route))?.position ?? null,
        append(home, route, plan) {
          const streams = state(home).streams;
          const stream = structuredClone(streams.get(key(route)) ?? {
            position: null, events: new Set(), records: [], visible: "",
          });
          const { instance, revision, events, digest } = plan({
            current: stream.position, has: ref => stream.records.some(r => r.ref === ref),
          });
          let addedRecords = 0;
          const learnedAt = new Date().toISOString();
          for (const event of events) {
            if (stream.events.has(event.key)) throw new Error("duplicate key");
            stream.events.add(event.key);
            const sequence = stream.events.size;
            stream.visible = [stream.visible, event.occurredAt, event.availableAt ?? ""].sort().at(-1);
            const refs = new Set();
            for (const item of event.entries) {
              if (refs.has(item.ref)) throw new Error("duplicate ref");
              refs.add(item.ref);
              stream.records.unshift({
                ...item, sequence, id: stream.records.length + 1, eventKey: event.key,
                occurredAt: event.occurredAt, visibleAt: stream.visible, learnedAt,
              });
              addedRecords++;
            }
          }
          const sequence = stream.events.size;
          stream.position = { instance, revision, sequence, digest };
          streams.set(key(route), stream);
          return { ...route, revision, sequence, addedEvents: events.length, addedRecords };
        },
        read(home, route, at, select) {
          const stream = state(home).streams.get(key(route));
          if (!stream) throw new Error("missing stream");
          const visible = stream.records.filter(r => !at || r.visibleAt <= at);
          return select({
            instance: stream.position.instance,
            rows: visible.map(({ body, ...meta }) => meta),
            body: id => visible.find(r => r.id === id).body,
            candidates: () => null,
          });
        },
      });
    },
  });
}

function client(runtime, home) {
  return async (...args) => {
    const lines = [];
    const capture = s => lines.push(s);
    const code = await runCli(runtime, "test", ["--home", home, "--json", ...args], {
      log: capture, error: capture,
    });
    assert.equal(lines.length, 1);
    const data = JSON.parse(lines[0]);
    assert.equal(code, data.ok ? 0 : 1);
    return data;
  };
}

async function scenario(provider, home) {
  const runtime = await startApplication(provider);
  const run = client(runtime, home);
  try {
    assert.deepEqual(runtime.failed, []);
    assert.equal((await run("init")).created, true);
    assert.equal((await run("doctor")).ok, true);
    assert.equal((await run("remember", "周五排练", "--ref", "plan")).sequence, 1);
    assert.equal((await run("remember", "带上谱子", "--ref", "bag", "--link", "plan")).sequence, 2);
    assert.equal((await run("remember", "改为周三排练", "--ref", "plan")).sequence, 3);
    assert.equal((await run("cursor")).cursor.sequence, 3);
    const { records } = await run("recall", "周五");
    assert.deepEqual(records.map(r => r.reason), ["match", "revision", "linked"]);

    const route = destination("book", "main");
    const input = { version: 1, revision: 1, instance: "sample", events: [
      { key: "1", occurredAt: "2026-01-01T00:00:00Z", entries: [{ref:"a",kind:"entry",body:"风景"}] },
      { key: "2", occurredAt: "2026-02-01T00:00:00Z", entries: [{ref:"a",kind:"entry",body:"人物"}] },
    ] };
    const service = runtime.require("memory");
    assert.equal(service.ingest(home, route, input).addedEvents, 2);
    assert.equal(service.ingest(home, route, input).addedEvents, 0);
    const at = "2026-01-15T00:00:00Z";
    const early = await run("recall", "风景", "--source", "book", "--at", at);
    assert.equal(early.records[0].replacedBySequence, null);
    assert.deepEqual((await run("recall", "人物", "--source", "book", "--at", at)).records, []);
    assert.deepEqual((await run("recall", "人物")).records, []);
    return records.map(({ ref, sequence, body, reason, replacedBySequence }) =>
      ({ ref, sequence, body, reason, replacedBySequence }));
  } finally {
    await runtime.dispose();
    assert.throws(() => runtime.require("memory"), /已停止/);
  }
}

test("same CLI, memory and retrieval run against SQLite and a file-free Map", async () => {
  const root = mkdtempSync(join(tmpdir(), "jianzhi-switch-"));
  const volatile = join(root, "volatile");
  let closed = 0;
  const expected = await scenario(sqlite, join(root, "persistent"));
  assert.deepEqual(await scenario(volatileStorage(() => closed++), volatile), expected);
  assert.equal(closed, 1);
  assert.equal(existsSync(volatile), false);
});

test("a failed retrieval plugin is released; independent commands work and no hidden fallback runs", async () => {
  let cleaned = 0;
  const broken = defineComponent({
    name: "broken",
    inject: ["storage"],
    apply(ctx) {
      ctx.effect(() => () => { cleaned++; });
      throw new Error("synthetic activation failure");
    },
  });
  const runtime = await startRuntime([sqlite, broken, memory]);
  try {
    assert.deepEqual(runtime.failed, ["broken"]);
    assert.equal(cleaned, 1);
    const run = client(runtime, mkdtempSync(join(tmpdir(), "jianzhi-degraded-")));
    assert.equal((await run("init")).ok, true);
    assert.equal((await run("remember", "故障期间仍可记录")).ok, true);
    assert.match((await run("recall", "故障")).error, /retrieval/);
    assert.equal((await run("cursor")).cursor.sequence, 1);
  } finally {
    await runtime.dispose();
  }
  assert.equal(cleaned, 1);
});

test("missing providers leave consumers unavailable; dependency order is independent of registration", async () => {
  const pending = await startRuntime([memory, retrieval]);
  assert.throws(() => pending.require("memory"), /不可用/);
  assert.throws(() => pending.require("retrieval"), /不可用/);
  await pending.dispose();
  let count = 0;
  const runtime = await startRuntime([retrieval, memory, volatileStorage(() => count++)]);
  assert.equal(typeof runtime.require("memory").remember, "function");
  assert.equal(typeof runtime.require("retrieval").recall, "function");
  await runtime.dispose();
  await runtime.dispose();
  assert.equal(count, 1);
});
