import type { Investigation, Investigator, Proposal } from "@jianzhi/protocol";

// A deliberately narrow observation grammar. A mixed unit, third group or
// unparsed note could be contrary evidence, so never drop it to obtain a fit.
const hypothesis = /^([\p{L}\p{N}_-]{1,32}?)(?:能否|能|可以|是否可以)(缩短|减少|降低|提高|增加|延长|提升)(\p{L}{1,32}?)(?:吗)?[?]?$/u;
const measurement = /^([\p{L}\p{N}_-]{1,32}):\s*(\p{L}{1,32})\s*(\d{1,9}(?:\.\d{1,4})?)\s*([\p{L}%]{1,12})$/u;
const counterLabel = /^(?:反例|反证|例外)\s*:/u;

type Sample = { index: number; value: number };

function median(group: Sample[]) {
  const sorted = group.map(sample => sample.value).sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2;
}

function compare(question: string, records: string[]): Proposal | null {
  const match = hypothesis.exec(question);
  if (!match) return null;
  const [, target, verb, metric] = match;
  const smaller = verb === "缩短" || verb === "减少" || verb === "降低";
  const trial: Sample[] = [], baseline: Sample[] = [];
  let unit: string | undefined, reference: string | undefined;
  for (const [index, record] of records.entries()) {
    const row = measurement.exec(record);
    if (!row || row[2] !== metric) return null;
    unit ??= row[4];
    if (row[4] !== unit) return null;
    // Integer ten-thousandths keep decimal ties exact, including even group sizes.
    const sample = { index, value: Math.round(Number(row[3]) * 10000) };
    if (row[1] === target) trial.push(sample);
    else {
      reference ??= row[1];
      if (row[1] !== reference) return null;
      baseline.push(sample);
    }
  }
  if (!baseline.length || !trial.length) return null;

  const threshold = median(baseline);
  const supporting = baseline.map(sample => sample.index);
  const counter: number[] = [];
  for (const { index, value } of trial) {
    const fits = smaller ? value < threshold : value > threshold;
    (fits ? supporting : counter).push(index);
  }
  // The inputs have up to four decimals, so a midpoint needs at most five.
  const display = (n: number) => Number((n / 10000).toFixed(5)) + String(unit);
  const conclusion = counter.length ? `有 ${counter.length} 条未达到预期方向。` : "本次未见相反样本。";
  return {
    finding: `${metric}中位数，${reference}为 ${display(threshold)}，${target}为 ${display(median(trial))}。` +
      `${target}有 ${trial.length - counter.length}/${trial.length} 条${smaller ? "低于" : "高于"}对照中位数。${conclusion}`,
    supporting, counter,
    alternative: "两组的输入、负载或测量时段可能不同，这些差异也能影响结果。",
    unknown: "控制上述条件后，观察到的差异能否重复？现有样本无法确定因果关系。",
    resumeWhen: `取得同一条件下两组配对的${metric}记录后，再比较差异和例外。`,
    useful: counter.length > 0 || (baseline.length > 1 && trial.length > 1),
  };
}

function review(kind: Investigation["kind"], records: string[]): Proposal | null {
  const supporting: number[] = [], counter: number[] = [];
  for (const [index, record] of records.entries()) {
    (counterLabel.test(record) ? counter : supporting).push(index);
  }
  if (!supporting.length) return null;
  const commitment = kind === "commitment";
  return {
    finding: `可核对 ${supporting.length} 条记录，另有 ${counter.length} 条标为反例或例外。尚未核实内容。`,
    supporting, counter,
    alternative: "记录可能来自不同条件或同一事件的多次转述，不能按条数判断可靠性。",
    unknown: commitment ? "前提是否成立，完成结果是否有独立回执？" : "能否在同样条件下找到支持或反驳原判断的观察？",
    resumeWhen: commitment ? "在取得可核实的原始回执后人工复核。" : "有同条件对照或新的反例时再复查。",
    useful: false,
  };
}

export const offline: Investigator = {
  model: "offline",
  async investigate(input, signal) {
    signal.throwIfAborted();
    const records = input.records.map(text => text.normalize("NFKC").trim());
    if (records.some(text => !text)) return null;
    const question = input.question.normalize("NFKC").trim();
    if (input.kind !== "commitment") {
      const proposal = compare(question, records);
      if (proposal) return proposal;
    }
    return review(input.kind, records);
  },
};
