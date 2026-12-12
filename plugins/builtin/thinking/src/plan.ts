import { createHash } from "node:crypto";
import type { Citation, FocusRevision, Investigation, RecordInfo, ResearchView, ThinkRun } from "@jianzhi/protocol";

export type Plan = {
  origin: Citation;
  evidence: Citation[];
  focusId?: string;
  muted: boolean;
  input: Investigation;
  fingerprint: string;
};

function eligible(focus: FocusRevision) {
  return !focus.paused && !focus.dismissed && !focus.archived && !focus.resolution &&
    focus.action !== "revoke" && focus.spec.kind !== "prediction";
}

// Filter revisions before following links. Never rediscover a managed topic as
// a free question after it is paused, resolved, dismissed or revoked.
export function current(view: ResearchView) {
  if (view.runs.some(r => r.savedAt > view.now) || view.focuses.some(f => f.savedAt > view.now) ||
      view.rows.some(row => row.learnedAt > view.now)) {
    throw new Error("本地时钟回退或经历不完整，暂不读取思考进度。");
  }
  const rows = new Map<string, RecordInfo>();
  for (const row of view.rows) {
    if (!rows.has(row.ref) && row.visibleAt <= view.now && row.learnedAt <= view.now) rows.set(row.ref, row);
  }
  const focuses = new Map(view.focuses.map(f => [f.id, f]));
  const revisions = new Map(view.rows.map(r => [r.eventKey, r]));
  const revoked = new Set<string>();
  const managed = new Set<string>();
  const active = new Set<string>();
  for (const ref of rows.keys()) {
    if (view.retiredOrigin?.(ref)) {
      managed.add(ref);
      revoked.add(ref);
    }
  }
  for (const focus of focuses.values()) {
    managed.add(focus.origin.ref);
    if (focus.action === "revoke") revoked.add(focus.origin.ref);
    if (eligible(focus)) active.add(focus.origin.ref);
  }
  // Two explicit focuses may share an origin. Revoking one does not stop the
  // other, but an unrelated topic cannot inherit that exception through a link.
  function permitted(row: RecordInfo, own?: string) {
    return [row.ref, ...row.related].every(ref => ref === own || !revoked.has(ref));
  }
  function allowed(row: RecordInfo, subject: string) {
    return row.kind === "experience" && permitted(row, subject) &&
      [row.ref, ...row.related].every(ref => !managed.has(ref) || active.has(ref));
  }
  function visible(run: ThinkRun) {
    const focus = run.focusId && focuses.get(run.focusId);
    if (run.focusId && (!focus || focus.action === "revoke" || focus.origin.ref !== run.origin.ref)) return false;
    return [run.origin, ...run.evidence].every(c => {
      const row = revisions.get(c.eventKey);
      return row && permitted(row, focus ? focus.origin.ref : undefined);
    });
  }
  return { rows, focuses, managed, allowed, revisions, visible };
}

function cite(row: RecordInfo, scope: string, instance: string): Citation {
  const { ref, sequence, eventKey } = row;
  return { source: "local", scope, instance, ref, sequence, eventKey };
}

export function sameTopic(r: { origin: Citation; focusId?: string }, topic: Plan) {
  return topic.origin.ref === r.origin.ref && topic.focusId === r.focusId;
}

type Topic = {
  origin: RecordInfo;
  related: RecordInfo[];
  kind: Investigation["kind"];
  focus?: FocusRevision;
};

const priority = { commitment: 0, question: 1, opportunity: 2 };

export function plan(view: ResearchView, scope: string, snapshot: ReturnType<typeof current>): Plan | null {
  const { rows, focuses, managed, allowed } = snapshot;
  const links = new Map<string, RecordInfo[]>();
  const deferred = new Set<string>();
  for (const row of rows.values()) {
    for (const ref of new Set(row.related)) {
      const origin = rows.get(ref);
      if (!origin || row.sequence <= origin.sequence || !allowed(origin, ref)) continue;
      if (!allowed(row, ref)) {
        deferred.add(ref);
        continue;
      }
      const group = links.get(ref) ?? [];
      group.push(row);
      links.set(ref, group);
    }
  }

  for (const ref of deferred) links.delete(ref);

  const topics: Topic[] = [];
  for (const focus of focuses.values()) {
    if (!eligible(focus) || focus.spec.kind === "prediction") continue;
    const origin = rows.get(focus.origin.ref);
    const related = links.get(focus.origin.ref);
    if (!origin || !related || origin.eventKey !== focus.origin.eventKey) continue;
    if ([focus.activation, focus.progress].some(c => c && rows.get(c.ref)?.eventKey !== c.eventKey)) continue;
    topics.push({ focus, kind: focus.spec.kind, origin, related });
  }
  for (const [ref, related] of links) {
    const origin = rows.get(ref);
    if (origin && !managed.has(ref) && related.length >= 2 && /[?？]$/u.test(view.body(origin.id).trim())) {
      topics.push({ origin, related, kind: "question" });
    }
  }

  // Review an entire related set or defer it. Trimming solely by recency could
  // lose the observation that contradicts the apparent pattern.
  topics.sort((a, b) => priority[a.kind] - priority[b.kind] ||
    b.related[0]!.sequence - a.related[0]!.sequence);
  const receipts = new Map(view.runs.map(r => [r.id, r]));
  for (const { origin, related, kind, focus } of topics) {
    if (related.length > 12) continue;
    const question = view.body(origin.id);
    const group = [...related].reverse();
    const records = group.map(r => view.body(r.id));
    const content = group.map((r, i) => JSON.stringify([r.ref, records[i]])).sort();
    const fingerprint = createHash("sha256").update(JSON.stringify([focus?.id, kind, origin.ref, question, content])).digest("hex");
    const selected: Plan = {
      origin: cite(origin, scope, view.instance), ...(focus && { focusId: focus.id }),
      muted: !!focus?.muted, fingerprint,
      evidence: group.map(r => cite(r, scope, view.instance)),
      input: { kind, question, records },
    };
    // Reservation order survives out-of-order completions. A final receipt
    // proving zero invocations permits a fresh grant under a new run id.
    const last = view.runs.findLast(r => r.status === "reserved" &&
      receipts.get(r.id)?.usage.calls !== 0 && sameTopic(r, selected));
    if (last?.fingerprint !== fingerprint && !view.attempted?.(fingerprint)) return selected;
  }
  return null;
}
