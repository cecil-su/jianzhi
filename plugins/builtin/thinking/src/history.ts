import type { Citation, Proposal, ResearchView, ThinkReport, ThinkRun } from "@jianzhi/protocol";
import { current, type Plan } from "./plan.js";

// Never treat a prior statement as evidence. Carry it as a separate checkpoint
// only if all its sources still belong to the current, permitted investigation.
export function resume(topic: Plan, prior: ThinkRun | undefined, model: string): ThinkRun["delta"] {
  if (!prior?.result) return;
  const original = new Map(prior.evidence.map(c => [c.ref, c]));
  const added: number[] = [], revised: number[] = [];
  for (const [i, c] of topic.evidence.entries()) {
    const old = original.get(c.ref);
    if (!old) added.push(i);
    else if (old.eventKey !== c.eventKey) revised.push(i);
    original.delete(c.ref);
  }
  const reused = !original.size && !revised.length && prior.model === model &&
    prior.origin.eventKey === topic.origin.eventKey;
  if (reused) {
    const { finding, unknown, resumeWhen } = prior.result;
    topic.input.previous = { finding, unknown, resumeWhen };
  }
  return { previousId: prior.id, added, revised, removed: original.size, reused };
}

export function assess(run: ThinkRun, result: Proposal, prior: ThinkRun | undefined, muted: boolean) {
  run.result = result;
  if (run.delta && prior?.result) {
    const counters = new Set(prior.result.counter.map(i => prior.evidence[i]?.eventKey));
    run.delta = {
      ...run.delta, findingChanged: prior.result.finding !== result.finding,
      newCounter: result.counter.some(i => !counters.has(run.evidence[i]!.eventKey)),
    };
    if (!run.delta.findingChanged && !run.delta.newCounter) return;
  }
  if (!muted && result.useful && result.supporting.length + result.counter.length >= 2) {
    run.communication = "review";
  }
}

export function reports(view: ResearchView, scope: string, id?: string): ThinkReport[] {
  const { rows, revisions, visible } = current(view);
  const runs = new Map(view.runs.map(r => [r.id, r]));

  const items: ThinkReport[] = [];
  for (const run of runs.values()) {
    if ((id !== undefined && id !== run.id) || !visible(run)) continue;
    let outdated = false;
    function quote(c: Citation) {
      const row = revisions.get(c.eventKey);
      if (c.source !== "local" || c.scope !== scope || c.instance !== view.instance ||
          !row || row.sequence !== c.sequence || row.ref !== c.ref || row.kind !== "experience" ||
          row.visibleAt > run.savedAt || row.learnedAt > run.savedAt) {
        throw new Error("调查依据不完整，请核对经历库。");
      }
      if (rows.get(c.ref) !== row) outdated = true;
      return view.body(row.id);
    }
    const question = quote(run.origin);
    const records = run.evidence.map(quote);
    const previous = run.delta && runs.get(run.delta.previousId);
    const item: ThinkReport = { run, question, records, outdated };
    if (previous?.result && visible(previous)) item.previousFinding = previous.result.finding;
    items.push(item);
  }
  return items.reverse();
}
