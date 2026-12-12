import type { Journal, Review, Revision } from "@jianzhi/protocol";

// Dependencies always point backwards to a specific version. Walk in commit
// order so a correction invalidates even indirect descendants in one pass.
export function review(view: Journal, at: string): Review[] {
  const history = view.history.filter(r => r.savedAt <= at);
  const latest = new Map(history.map(r => [r.id, r]));
  const current = new Map<string, number>();
  const visible = view.rows.filter(r => r.visibleAt <= at && r.learnedAt <= at);
  const records = new Map(visible.map(r => [JSON.stringify([r.ref, r.sequence]), r]));
  const heads = new Map(visible.reverse().map(r => [r.ref, r.sequence]));

  return history.map(r => {
    const { evidence: e, interval, basedOn } = r;
    const row = records.get(JSON.stringify([e.ref, e.sequence]));
    if (!row || row.eventKey !== e.eventKey || e.instance !== view.instance || row.kind === "removed") {
      throw new Error("认知证据不完整，请检查经历库。");
    }
    let state: Review["state"];
    if (latest.get(r.id) !== r) state = "superseded";
    else if (heads.get(e.ref) !== e.sequence || (basedOn && current.get(basedOn.id) !== basedOn.version)) {
      state = "review";
    } else if (interval && (at < interval.from || at >= interval.until)) state = "outside";
    else {
      state = r.confirmed ? "confirmed" : "candidate";
      current.set(r.id, r.version);
    }
    return { ...r, state, quote: view.body(row.id) };
  });
}

export function checkParent(view: Journal, id: string, { basedOn, domain }: Pick<Revision, "basedOn" | "domain">, at = view.now) {
  if (!basedOn) return;
  const parent = review(view, at).findLast(r => r.id === basedOn.id);
  if (!parent || parent.id === id || parent.version !== basedOn.version || parent.domain !== domain ||
      (parent.state !== "confirmed" && parent.state !== "candidate")) {
    throw new Error("派生依据不存在、已失效或跨领域。");
  }
}
