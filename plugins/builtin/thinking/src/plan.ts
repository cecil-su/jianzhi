import { createHash } from "node:crypto";
import type { Citation, FocusRevision, Investigation, RecordInfo, ResearchView } from "@jianzhi/protocol";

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
  const rows = new Map<string, RecordInfo>();
  for (const row of view.rows) {
    if (!rows.has(row.ref) && row.visibleAt <= view.now && row.learnedAt <= view.now) rows.set(row.ref, row);
  }
  const focuses = new Map(view.focuses.map(f => [f.id, f]));
  const managed = new Set<string>();
  const active = new Set<string>();
  for (const focus of focuses.values()) {
    managed.add(focus.origin.ref);
    if (eligible(focus)) active.add(focus.origin.ref);
  }
  function allowed(row: RecordInfo) {
    return row.kind === "experience" && [row.ref, ...row.related].every(ref => !managed.has(ref) || active.has(ref));
  }
  return { rows, focuses, managed, allowed };
}

function cite(row: RecordInfo, scope: string, instance: string): Citation {
  const { ref, sequence, eventKey } = row;
  return { source: "local", scope, instance, ref, sequence, eventKey };
}

type Topic = {
  origin: RecordInfo;
  related: RecordInfo[];
  kind: Investigation["kind"];
  focus?: FocusRevision;
};

const priority = { commitment: 0, question: 1, opportunity: 2 };

export function plan(view: ResearchView, scope: string): Plan | null {
  const { rows, focuses, managed, allowed } = current(view);
  const links = new Map<string, RecordInfo[]>();
  for (const row of rows.values()) {
    if (!allowed(row)) continue;
    for (const ref of new Set(row.related)) {
      const origin = rows.get(ref);
      if (!origin || row.sequence <= origin.sequence || !allowed(origin)) continue;
      const group = links.get(ref) ?? [];
      group.push(row);
      links.set(ref, group);
    }
  }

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
  const seen = new Set(view.runs.map(r => r.fingerprint));
  topics.sort((a, b) => priority[a.kind] - priority[b.kind] ||
    b.related[0]!.sequence - a.related[0]!.sequence);
  for (const { origin, related, kind, focus } of topics) {
    if (related.length > 12) continue;
    const question = view.body(origin.id);
    const group = [...related].reverse();
    const records = group.map(r => view.body(r.id));
    const content = group.map((r, i) => JSON.stringify([r.ref, records[i]])).sort();
    const fingerprint = createHash("sha256").update(JSON.stringify([focus?.id, kind, origin.ref, question, content])).digest("hex");
    if (seen.has(fingerprint)) continue;
    return {
      origin: cite(origin, scope, view.instance), ...(focus && { focusId: focus.id }),
      muted: !!focus?.muted, fingerprint,
      evidence: group.map(r => cite(r, scope, view.instance)),
      input: { kind, question, records },
    };
  }
  return null;
}
