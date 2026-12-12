import { createHash } from "node:crypto";
import { normalize, type Citation, type FocusRevision, type Investigation, type RecordInfo,
  type ResearchView } from "@jianzhi/protocol";

export type Plan = {
  origin: Citation;
  evidence: Citation[];
  focusId?: string;
  muted: boolean;
  input: Investigation;
  fingerprint: string;
};

export function current(view: ResearchView) {
  const rows = new Map<string, RecordInfo>();
  for (const row of view.rows) {
    if (!rows.has(row.ref) && row.visibleAt <= view.now && row.learnedAt <= view.now) rows.set(row.ref, row);
  }
  const focuses = new Map(view.focuses.map(f => [f.id, f]));
  return { rows, focuses };
}

export function eligible(focus: FocusRevision) {
  return !focus.paused && !focus.dismissed && !focus.archived && !focus.resolution &&
    focus.action !== "revoke" && focus.spec.kind !== "prediction";
}

export function plan(view: ResearchView, scope: string): Plan | null {
  const { rows, focuses } = current(view);
  for (const focus of focuses.values()) {
    if (!eligible(focus) || focus.spec.kind !== "question") continue;
    const origin = rows.get(focus.origin.ref);
    if (!origin || origin.kind !== "experience" || origin.eventKey !== focus.origin.eventKey) continue;
    const related = [...rows.values()].filter(r => r.kind === "experience" && r.related.includes(origin.ref)).reverse();
    if (!related.length || related.length > 12) continue;
    const records = related.map(r => view.body(r.id));
    const fingerprint = createHash("sha256").update(JSON.stringify([focus.id, origin.eventKey,
      records.map(normalize)])).digest("hex");
    if (view.runs.some(r => r.fingerprint === fingerprint)) continue;
    return {
      origin: focus.origin, focusId: focus.id, muted: !!focus.muted, fingerprint,
      evidence: related.map(({ ref, sequence, eventKey }) =>
        ({ source: "local", scope, instance: view.instance, ref, sequence, eventKey })),
      input: { kind: focus.spec.kind, question: view.body(origin.id), records },
    };
  }
  return null;
}
