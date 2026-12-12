import { turnFields, userText } from "@jianzhi/kernel";
import { destination, name, sensitive, type AssessmentGrant, type ContextGrant, type ContextResult,
  type EvidencePacket, type EvidenceRecord, type Journal, type RecordInfo, type Retrieval, type Storage } from "@jianzhi/protocol";
import { z } from "zod";
import { maxResults, neighbours, select } from "./select.js";

export const requestFields = {
  strategy: z.enum(["direct", "related"]).optional(),
  ...turnFields, scope: name, bytes: z.int().positive().max(65536),
  term: z.string().max(256).refine(s => !!s.trim() && s.isWellFormed()).optional(),
};
const request = z.strictObject({
  ...requestFields, allow: z.literal("local.context"),
});

type Lookup = Pick<ContextGrant, "scope" | "term" | "bytes" | "strategy">;

export function questionFor(spec: ContextGrant | AssessmentGrant, envelope: unknown) {
  if (sensitive.test(JSON.stringify(spec))) throw new Error("上下文请求疑似含凭据。");
  const question = userText(spec, envelope);
  if (question && spec.term !== undefined && !question.includes(spec.term)) {
    throw new Error("检索片段必须来自本轮用户原文。");
  }
  return question;
}

// A correction can be a different note for the same confirmed topic.
// Never promote an inference, a superseded confirmation or an expired
// exception into current context, even if the old text matched verbatim.
function topics(scope: string, view: Journal, latest: Map<string, RecordInfo>) {
  const heads = new Map(view.history.map(r => [r.id, r]));
  const byEvent = new Map(view.rows.map(row => [row.eventKey, row]));
  const current = new Map<string, RecordInfo>();
  const confirmed = new Map<RecordInfo, EvidenceRecord["confirmations"]>();
  const previous = new Map<RecordInfo, Set<string>>();
  for (const r of view.history) {
    if (r.savedAt > view.now) throw new Error("本地时钟回退，暂不构建上下文。");
    if (!r.confirmed || r.kind !== "observation" || r.domain !== "personal" || r.basedOn) continue;
    const { id, version, evidence: e, interval } = r;
    const row = byEvent.get(e.eventKey);
    if (e.source !== "local" || e.scope !== scope || e.instance !== view.instance ||
        !row || row.ref !== e.ref || row.sequence !== e.sequence || view.body(row.id) !== r.text) {
      throw new Error("无法核实确认项的原文。");
    }
    if (heads.get(id) !== r || latest.get(row.ref) !== row || (interval && (view.now < interval.from || view.now >= interval.until))) {
      const ids = previous.get(row) ?? new Set<string>();
      ids.add(id);
      previous.set(row, ids);
      continue;
    }
    current.set(id, row);
    const entries = confirmed.get(row) ?? [];
    entries.push({ id, version, ...(interval ? { interval } : {}) });
    confirmed.set(row, entries);
  }
  return { current, confirmed, previous };
}

type Delivery = Exclude<ContextResult, { ignored: true }>;

function build(view: Journal, spec: Lookup, question: string): Delivery {
  const expand = spec.strategy !== "direct";
  const { scope, bytes } = spec;
  if (view.rows.some(r => r.visibleAt > view.now || r.learnedAt > view.now || r.kind !== "experience")) {
    throw new Error("无法核实本地经历的时间或来源。");
  }
  const { latest, direct } = select(view, spec.term ?? question);
  const { current, confirmed, previous } = topics(scope, view, latest);
  const selected = new Map<RecordInfo, EvidenceRecord["via"]>();
  const limited = { status: "limited", bytes: 0, packet: null } as const;

  function corrections(row: RecordInfo) {
    if (!expand) return;
    for (const id of previous.get(row) ?? []) {
      const correction = current.get(id);
      if (correction && !selected.has(correction)) selected.set(correction, "correction");
    }
  }

  function include(row: RecordInfo, via: EvidenceRecord["via"]) {
    corrections(row);
    if (previous.has(row) && !confirmed.has(row)) return;
    if (!selected.has(row) || via === "match" || via === "revision") selected.set(row, via);
  }

  for (const match of direct.values()) {
    const row = latest.get(match.ref)!;
    if (match !== row) corrections(match);
    include(row, row === match ? "match" : "revision");
    if (selected.size > maxResults) return limited;
  }
  for (let hop = 0; expand && hop < 2 && selected.size; hop++) {
    const count = selected.size;
    for (const row of neighbours(latest, [...selected.keys()])) {
      include(row, "linked");
      if (selected.size > maxResults) return limited;
    }
    if (selected.size === count) break;
  }
  if (!selected.size) return { status: "empty", bytes: 0, packet: null };

  // Only expose edges within this projection. Keep untrusted text separate
  // from the question and bind every quote to its exact current revision.
  const refs = new Set([...selected.keys()].map(row => row.ref));
  const packet: EvidencePacket = { version: 1, question, records: [] };
  for (const [row, via] of selected) {
    const { ref, sequence, eventKey, occurredAt } = row;
    const text = view.body(row.id);
    if (Buffer.byteLength(text) > bytes) return limited;
    if (!text.isWellFormed() || sensitive.test(text)) throw new Error("原文无法安全提供。");
    packet.records.push({
      evidence: { source: "local", scope, instance: view.instance, ref, sequence, eventKey },
      occurredAt, via, text, related: row.related.filter(r => refs.has(r)), confirmations: confirmed.get(row) ?? [],
    });
  }
  // Never slice through a note or silently omit a correction to fit.
  const size = Buffer.byteLength(JSON.stringify(packet));
  return size > bytes ? limited : { status: "ready", bytes: size, packet };
}

export function snapshot(storage: Storage, home: string, spec: Lookup, question: string) {
  if (!storage.journal) throw new Error("存储不支持上下文核验。");
  return storage.journal(home, destination("local", spec.scope), "current", view => ({
    position: view.position, delivery: build(view, spec, question),
  }));
}

export function context(storage: Storage, lifetime: AbortSignal): Retrieval["context"] {
  return (home, grant, envelope) => {
    const parsed = request.safeParse(grant);
    if (!parsed.success || lifetime.aborted) throw new Error("缺少有效的本次上下文许可或预算。");
    const spec = parsed.data;
    const question = questionFor(spec, envelope);
    if (!question) return { ignored: true };
    return snapshot(storage, home, spec, question).delivery;
  };
}
