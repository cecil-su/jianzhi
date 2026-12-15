import { createHash } from "node:crypto";
import { destination, name, sensitive, type ContinuityView, type EpisodePlan, type EpisodeRevision, type Episodes,
  type EpisodeView, type Evidence, type RecordInfo, type Route, type Storage } from "@jianzhi/protocol";
import { z } from "zod";

const positive = z.int().positive();
const text = (limit: number) => z.string().trim().min(1).max(limit)
  .refine(s => s.isWellFormed() && !s.includes("\0") && !sensitive.test(s.normalize("NFKC")));
const evidence = z.array(z.strictObject({ ref: name, sequence: positive })).min(1).max(8)
  .refine(items => new Set(items.map(v => v.ref)).size === items.length);
const point = z.strictObject({
  kind: z.enum(["statement", "decision", "finding", "inference", "open"]), text: text(800), evidence,
});
const episode = z.strictObject({ id: name, title: text(120), points: z.array(point).min(1).max(12) });
const retire = z.strictObject({ id: name, evidence });
const patch = z.strictObject({ upsert: z.array(episode).max(12), retire: z.array(retire).max(12) });
const revision = z.strictObject({
  revision: positive, through: positive, agent: name, savedAt: z.iso.datetime(),
  entries: z.array(episode.extend({ updated: positive })), retired: z.array(retire),
});

function safe(value: unknown) {
  if (sensitive.test(JSON.stringify(value).normalize("NFKC"))) throw new Error("情景资料疑似含凭据。");
}

function origins({ entries, retired }: Pick<EpisodeRevision, "entries" | "retired">, latest: Map<string, RecordInfo>) {
  const cited = new Set([...entries.flatMap(item => item.points), ...retired]
    .flatMap(p => p.evidence.map(e => e.ref)));
  return [...cited].map(ref => {
    const { kind, sequence } = latest.get(ref)!;
    return { ref, sequence, kind };
  });
}

function state(view: ContinuityView, route: Route, at?: number) {
  const scope = destination(route.source, route.scope);
  if (!view.episodes) throw new Error("存储不支持情景整理。");
  if (at !== undefined && !positive.safeParse(at).success) throw new Error("请指定有效情景版本。");
  const raw = view.episodes.read(at);
  if (at !== undefined && !raw) throw new Error("未找到该情景版本。");
  const parsed = revision.safeParse(raw);
  if (raw && !parsed.success) throw new Error("情景版本格式无效。");
  const previous = parsed.data;
  const head = view.position.sequence;
  if (previous && (previous.through > head || previous.savedAt > view.now)) throw new Error("情景进度或时间无效。");
  const latest = new Map<string, RecordInfo>();
  for (const r of view.rows) {
    if (r.visibleAt > view.now || r.learnedAt > view.now) throw new Error("经历尚不可见。");
    if (!latest.has(r.ref)) latest.set(r.ref, r);
  }
  // Never serve a title or the other statements of an invalidated episode.
  const live = (e: Evidence) => {
    const row = latest.get(e.ref);
    return row && row.kind !== "removed" && row.sequence === e.sequence && row.sequence <= (previous?.through ?? 0);
  };
  const entries = previous?.entries.filter(item => item.points.every(p => p.evidence.every(live))) ?? [];
  const retired = previous?.retired.filter(r => r.evidence.every(live)) ?? [];
  const current: EpisodeView = {
    ...scope, instance: view.position.instance, revision: previous?.revision ?? 0, head,
    through: previous?.through ?? 0, historical: at !== undefined,
    savedAt: previous?.savedAt ?? null, agent: previous?.agent ?? null,
    invalidated: (previous?.entries.length ?? 0) - entries.length, entries,
    retired, sources: origins({ entries, retired }, latest),
  };
  safe(current);
  return { current, latest, ledger: view.episodes };
}

// Do not split a source event. Superseded revisions are never sent, even
// when the replacement falls in a later batch. The cursor belongs only to J5.
function prepare(view: ContinuityView, route: Route) {
  const { current, latest, ledger } = state(view, route);
  const records: EpisodePlan["records"] = [];
  let until = current.head;
  let size = JSON.stringify(current).length;
  let eventStart = 0;
  for (const row of [...latest.values()].reverse()) {
    if (row.sequence <= current.through) continue;
    if (records.at(-1)?.sequence !== row.sequence) eventStart = records.length;
    const { ref, sequence, kind, occurredAt, related } = row;
    const item = { ref, sequence, kind, occurredAt, related, body: view.body(row.id) };
    size += JSON.stringify(item).length + 1;
    if (size > 30000) {
      records.length = eventStart;
      if (!records.length) throw new Error("单个事件超出整理预算，未推进。");
      until = sequence - 1;
      break;
    }
    records.push(item);
  }
  safe(records);
  const basis = createHash("sha256").update(JSON.stringify([
    "episodes/v1", current, view.position, view.headKey, view.access, until, records,
  ])).digest("hex");
  const plan: EpisodePlan = { ...current, basis, until, records };
  return { plan, ledger, latest };
}

export function episodeService(log: NonNullable<Storage["continuity"]>): Episodes {
  return {
    current: (home, route, at) => log(home, route, "read", view => state(view, route, at).current),
    plan: (home, route) => log(home, route, "read", view => prepare(view, route).plan),
    apply(home, route, basis, agent, input) {
      const changes = patch.safeParse(input);
      if (!changes.success || !name.safeParse(agent).success) throw new Error("情景变更格式无效，未推进。");
      const { upsert, retire } = changes.data;
      safe([agent, changes.data]);
      if (new Set([...upsert, ...retire].map(v => v.id)).size !== upsert.length + retire.length) {
        throw new Error("同一情景不能重复变更。");
      }
      return log(home, route, "write", view => {
        const { plan, ledger, latest } = prepare(view, route);
        if (basis !== plan.basis || plan.until <= plan.through) throw new Error("整理依据已变化或没有增量，请重新核对。");
        const entries = new Map(plan.entries.map(item => [item.id, item]));
        const incoming = new Map(plan.records.map(r => [r.ref, r]));
        const next = plan.revision + 1;
        function added(e: Evidence) {
          const row = incoming.get(e.ref);
          return row && row.sequence === e.sequence && row.kind !== "removed";
        }
        for (const item of upsert) {
          const old = entries.get(item.id);
          if (!item.points.some(p => p.evidence.some(added))) throw new Error("情景变更缺少本批有效依据。");
          for (const p of item.points) {
            if (!p.evidence.some(added)) {
              if (!old?.points.some(v => JSON.stringify(v) === JSON.stringify(p))) {
                throw new Error("只能原样保留此前已核验的条目。");
              }
              continue;
            }
            if (!p.evidence.every(added)) throw new Error("新增条目只能引用本批有效原文。");
            if (p.kind === "statement" || p.kind === "decision") {
              const row = incoming.get(p.evidence[0]!.ref)!;
              const original = (plan.source === "pi" && plan.instance === "pi-live-v1" &&
                view.position.digest.startsWith("live:") && row.kind === "interactive") ||
                (plan.source === "local" && plan.instance === "local" && row.kind === "experience");
              if (p.evidence.length !== 1 || !original || row.body.trim() !== p.text) {
                throw new Error("表达或决定须完整引用一条原生记录或交互输入，不能将模型回答当作用户决定。");
              }
            }
          }
          entries.set(item.id, { ...item, updated: next });
        }
        for (const item of retire) {
          if (!entries.has(item.id) || !item.evidence.every(added)) throw new Error("取代情景需要已有情景与本批有效依据。");
          entries.delete(item.id);
        }
        const snapshot = { revision: next, through: plan.until, agent, savedAt: view.now,
          entries: [...entries.values()], retired: retire };
        if (JSON.stringify({ ...snapshot, sources: origins(snapshot, latest) }).length > 14000) {
          throw new Error("情景集合超出预算，请缩减后再提交。");
        }
        ledger.append(snapshot);
        return { revision: next, through: plan.until, remaining: plan.head - plan.until,
          updated: upsert.length, retired: retire.length };
      });
    },
  };
}
