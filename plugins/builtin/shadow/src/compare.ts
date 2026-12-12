import type { Citation, RecordInfo, ShadowChoice, ShadowMetric, ShadowReport, ShadowRevision,
  ShadowView, Split } from "@jianzhi/protocol";
import { canonical } from "@jianzhi/kernel";

function cite(scope: string, view: ShadowView, row: RecordInfo): Citation {
  const { ref, sequence, eventKey } = row;
  return { source: "local", scope, instance: view.instance, ref, sequence, eventKey };
}

// Both arms see the same pre-outcome snapshot. Compare at most one literal
// passage per arm. If the first passage exceeds the budget, do not truncate it.
export function choose(scope: string, view: ShadowView, query: string) {
  const budget = 4096;
  // Even abstention can depend on an oversized or ambiguous match.
  // Retain only internal deletion keys, never additional passages.
  const dependencies: ShadowRevision["dependencies"] = [];
  const heads = new Map<string, RecordInfo>();
  let baseline: ShadowChoice | null = null;
  let matched = false;
  for (const row of view.rows) {
    if (row.visibleAt > view.now || row.learnedAt > view.now) throw new Error("依据时间异常。");
    if (!heads.has(row.ref)) heads.set(row.ref, row);
    if (matched || row.kind !== "experience") continue;
    const body = view.body(row.id);
    if (!canonical(body).includes(query)) continue;
    matched = true;
    dependencies.push({ ref: row.ref });
    const bytes = Buffer.byteLength(body);
    if (bytes <= budget) baseline = { evidence: cite(scope, view, row), bytes };
  }

  const latest = new Map(view.mind.map(r => [r.id, r]));
  const choices = new Map<string, ShadowChoice>();
  for (const revision of latest.values()) {
    const { id, version, confirmed, domain, kind, interval, evidence, text } = revision;
    if (!confirmed || kind !== "observation" || domain !== "personal" || revision.basedOn ||
        revision.savedAt > view.now || (interval && (view.now < interval.from || view.now >= interval.until))) continue;
    const row = heads.get(evidence.ref);
    if (!row || row.kind !== "experience" || row.sequence !== evidence.sequence ||
        row.eventKey !== evidence.eventKey || evidence.instance !== view.instance ||
        evidence.source !== "local" || evidence.scope !== scope || view.body(row.id) !== text ||
        !canonical(text).includes(query)) continue;
    dependencies.push({ ref: row.ref, mindId: id });
    choices.set(row.eventKey, { evidence, bytes: Buffer.byteLength(text), mindId: id, mindVersion: version });
  }
  const [item] = choices.values();
  const candidate = choices.size === 1 && item && item.bytes <= budget ? item : null;
  return { baseline, candidate, dependencies };
}

export function expected(scope: string, view: ShadowView, first: ShadowRevision, ref: string, sequence: number) {
  const row = view.rows.find(r => r.sequence <= first.cutoff && r.ref === ref);
  if (!row || row.kind !== "experience" || row.sequence !== sequence ||
      row.visibleAt > first.savedAt || row.learnedAt > first.savedAt) {
    throw new Error("请指定封存时同范围有效的原文修订，资料不足时单列为未知。");
  }
  return cite(scope, view, row);
}

function metric(): ShadowMetric {
  return { hit: 0, missed: 0, wrong: 0, unnecessary: 0, correctSilence: 0, bytes: 0 };
}

function count(m: ShadowMetric, choice: ShadowChoice | null, truth: Citation | "silent") {
  m.bytes += choice?.bytes ?? 0;
  if (truth === "silent") {
    if (choice) m.unnecessary++;
    else m.correctSilence++;
  } else if (!choice) m.missed++;
  else if (choice.evidence.eventKey === truth.eventKey && choice.evidence.ref === truth.ref &&
      choice.evidence.sequence === truth.sequence) m.hit++;
  else m.wrong++;
}

export function summarize(group: Split, rows: ShadowRevision[]): ShadowReport {
  const report = { split: group, pending: 0, unknown: 0, evaluated: 0, baseline: metric(), candidate: metric() };
  for (const row of rows) {
    if (row.split !== group) continue;
    if (row.version === 1) report.pending++;
    else if (row.outcome === "unknown") report.unknown++;
    else if (row.outcome) {
      report.evaluated++;
      count(report.baseline, row.baseline, row.outcome);
      count(report.candidate, row.candidate, row.outcome);
    }
  }
  return report;
}
