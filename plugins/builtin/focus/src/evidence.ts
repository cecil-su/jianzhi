import type { Citation, FocusChange, FocusItem, FocusRevision, Pointer, RecordInfo, RevisionLog, Route } from "@jianzhi/protocol";

export type View = RevisionLog<FocusRevision>;

function visible(view: View, row: RecordInfo) {
  return row.visibleAt <= view.now && row.learnedAt <= view.now;
}

export function head(view: View, ref: string) {
  return view.rows.find(r => r.ref === ref && visible(view, r));
}

function citation(view: View, { source, scope }: Route, { ref, sequence, eventKey }: RecordInfo): Citation {
  return { source, scope, instance: view.instance, ref, sequence, eventKey };
}

export function cite(view: View, route: Route, pointer: Pointer): Citation {
  const row = head(view, pointer.ref);
  if (!row || row.kind !== "experience" || row.sequence !== pointer.sequence) {
    throw new Error("请指定本范围当前可见的原生经历修订。");
  }
  return citation(view, route, row);
}

function current(view: View, evidence: Citation) {
  const row = head(view, evidence.ref);
  return view.instance === evidence.instance && row?.eventKey === evidence.eventKey &&
    row.sequence === evidence.sequence && row.kind === "experience";
}

// Only the latest revision of each explicit link can trigger a review.
// A note changing its links must retire the previous revision too.
function pending(view: View, r: FocusRevision) {
  const after = Math.max(r.origin.sequence, r.progress?.sequence ?? 0, r.activation?.sequence ?? 0);
  const seen = new Set<string>();
  const result: Citation[] = [];
  for (const row of view.rows) {
    if (row.sequence <= after) break;
    if (!visible(view, row) || seen.has(row.ref)) continue;
    seen.add(row.ref);
    if (row.kind === "experience" && row.related.includes(r.origin.ref)) result.push(citation(view, r.origin, row));
  }
  return result;
}

export function project(view: View, r: FocusRevision): FocusItem {
  const row = view.rows.find(v => v.eventKey === r.origin.eventKey && v.ref === r.origin.ref &&
    v.sequence === r.origin.sequence && visible(view, v));
  if (!row || view.instance !== r.origin.instance) throw new Error("关注依据不可用。");
  const stale: FocusItem["stale"] = [];
  const quotes: FocusItem["quotes"] = {};
  for (const key of ["origin", "activation", "resolution", "progress"] as const) {
    const evidence = r[key];
    if (key !== "origin" && evidence) {
      const cited = view.rows.find(v => v.eventKey === evidence.eventKey && v.ref === evidence.ref &&
        v.sequence === evidence.sequence && visible(view, v));
      if (!cited || evidence.instance !== view.instance) throw new Error("关联依据不可用。");
      quotes[key] = view.body(cited.id);
    }
    if (key === "progress" && r.resolution) continue;
    if (evidence && !current(view, evidence)) stale.push(key);
  }
  const resolved = r.resolution && !stale.length;
  const links = r.dismissed || r.resolution ? [] : pending(view, r);
  const state = r.dismissed ? "dismissed" : resolved ? "resolved" : stale.length ? "review" :
    r.paused ? "dormant" : links.length ? "review" : r.spec.kind === "prediction" ? "candidate" :
    r.progress ? "exploring" : "observing";
  const next = r.dismissed || resolved ? "none" : stale.length ? "review" :
    r.spec.kind === "commitment" ? r.spec.condition && !r.activation ? "verify-condition" : "verify-outcome" :
    state === "review" ? "review" : "wait";
  return { ...r, title: view.body(row.id), state, next, pending: links, stale, quotes };
}

export function advance(view: View, route: Route, r: FocusRevision,
    input: Extract<FocusChange, { evidence: Pointer }>): FocusRevision {
  delete r.archived;
  const evidence = cite(view, route, input.evidence);
  const row = head(view, evidence.ref);
  if (!row || view.body(row.id) !== input.quote) throw new Error("请逐字核对该修订的完整原文。");
  if (input.action === "rebind") {
    if (row.ref !== r.origin.ref || row.sequence <= r.origin.sequence) throw new Error("需要同一原始引用的新修订。");
    // Explicitly re-check a corrected origin. Earlier receipts cannot transfer.
    delete r.activation;
    delete r.progress;
    delete r.resolution;
    return { ...r, origin: evidence };
  }
  if (!current(view, r.origin)) throw new Error("原始依据已修订，请先重新核对。");
  if (row.sequence <= r.origin.sequence || !row.related.includes(r.origin.ref)) {
    throw new Error("新依据必须在原始经历之后，并直接关联原始引用。");
  }
  if (input.action === "progress") {
    if (r.paused || r.resolution || row.sequence <= (r.progress?.sequence ?? 0)) {
      throw new Error("当前不可更新进度或依据过旧。");
    }
    return { ...r, progress: evidence };
  }
  const conditional = r.spec.kind === "commitment" && r.spec.condition;
  if (input.action === "activate") {
    if (!conditional || (r.activation && (current(view, r.activation) || row.sequence <= r.activation.sequence))) {
      throw new Error("没有待核验的生效前提。");
    }
    delete r.resolution;
    return { ...r, activation: evidence };
  }
  if (conditional && (!r.activation || !current(view, r.activation))) {
    throw new Error("尚未证实前提成立，不能认定已完成。");
  }
  if (row.sequence <= (r.resolution?.sequence ?? 0) || row.sequence <= (r.activation?.sequence ?? 0) ||
      row.sequence < (r.progress?.sequence ?? 0) ||
      pending(view, r).some(link => link.sequence > row.sequence)) {
    throw new Error("请先核对更新的依据，完成回执须晚于生效依据。");
  }
  return { ...r, resolution: evidence };
}
