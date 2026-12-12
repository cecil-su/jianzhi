import { createHash, randomUUID } from "node:crypto";
import { defineComponent } from "@jianzhi/kernel";
import { destination, type Memory, name, type Position, type Route, type Storage, samePosition, sensitive } from "@jianzhi/protocol";
import { z } from "zod";

const entry = z.strictObject({
  ref: name, kind: name, body: z.string().max(262144), related: z.array(name).max(256).default([]),
}).refine(r => r.kind === "removed" ? !r.body && !r.related.length : !!r.body.trim());
const time = z.iso.datetime({ offset: true }).transform(s => new Date(s).toISOString());
const event = z.strictObject({
  key: name, occurredAt: time, availableAt: time.optional(), entries: z.array(entry).max(1000),
});
const envelope = z.strictObject({
  version: z.literal(1), instance: name, revision: z.int().positive(), events: z.array(event).nonempty(),
});
type Event = z.infer<typeof event>;
const incompatible = "来源、版本或历史不一致，未写入。请核实来源和范围。";

function digest(events: Event[]) {
  return createHash("sha256").update(JSON.stringify(events)).digest("hex");
}

function check(events: Event[]) {
  if (sensitive.test(JSON.stringify(events))) throw new Error("资料疑似包含凭据，请核实并脱敏。");
}

function ingest(storage: Storage, home: string, route: Route, input: unknown, expected?: Position | null) {
  if (route.source === "local") throw new Error("local 保留给原生记录，请显式指定外部来源。");
  const parsed = envelope.safeParse(input);
  if (!parsed.success) throw new Error("经历格式不符合版本 1 合同。");
  const { instance, revision, events } = parsed.data;
  if (sensitive.test(instance)) throw new Error("来源实例标识疑似包含凭据。");
  const before = expected === undefined ? storage.cursor(home, route) : expected;
  if (before && (before.instance !== instance || revision < before.revision ||
      events.length < before.sequence || digest(events.slice(0, before.sequence)) !== before.digest)) {
    throw new Error(incompatible);
  }
  if (before?.revision === revision) {
    if (expected && !samePosition(storage.cursor(home, route), expected)) throw new Error(incompatible);
    if (events.length !== before.sequence) throw new Error(incompatible);
    return { ...route, revision, sequence: before.sequence, addedEvents: 0, addedRecords: 0 };
  }
  const fingerprint = digest(events);
  const offset = before?.sequence ?? 0;
  const pending = events.slice(offset);
  check(pending);
  return storage.append(home, route, ({ current }) => {
    if (!samePosition(current, before)) throw new Error(incompatible);
    return { instance, revision, digest: fingerprint, events: pending };
  });
}

function createMemory(storage: Storage): Memory {
  return {
    cursor: (home, route) => storage.cursor(home, route),
    ingest: (home, route, input, expected) => ingest(storage, home, route, input, expected),
    remember(home, scope, body, ref, links = []) {
      const route = destination("local", scope);
      const key = randomUUID();
      const parsed = entry.safeParse({ ref: ref ?? key, kind: "experience", body, related: links });
      if (!parsed.success) throw new Error("请检查正文、引用和关联标识。");
      const item = parsed.data;
      const events = [{ key, occurredAt: new Date().toISOString(), entries: [item] }];
      check(events);
      const result = storage.append(home, route, ({ current, has }) => {
        if (links.some(link => link === item.ref || !has(link))) {
          throw new Error("关联必须指向同一范围中已有的其他记录。");
        }
        return { instance: "local", revision: (current?.sequence ?? 0) + 1, digest: "", events };
      });
      return { ...result, ref: item.ref };
    },
  };
}

export const memory = defineComponent({
  name: "memory",
  inject: ["storage"],
  apply(ctx) {
    ctx.provide("memory", createMemory(ctx.storage));
  },
});
