// Test-only structured input. Each row is independent of any other text.
// A valid anchor is a literal substring, never an inferred alias or ID.
import { normalize } from "@jianzhi/protocol";
import { counts, grams } from "./support-search.mjs";
import { gap } from "./span-select.mjs";

const kinds = new Set(["日期", "时刻", "时长", "频率", "数量", "费用", "地点", "人物", "物品",
  "属性", "方式", "原因", "状态", "其他"]);

export function indexFrames(rows) {
  const index = new Map();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 7) throw new Error("标注字段数量错误");
    const [text, kind, ...roles] = row;
    if (typeof text !== "string" || !text.trim() || !text.isWellFormed() || index.has(text) ||
        !kinds.has(kind) || !roles.every(s => s === null ||
          (typeof s === "string" && s.trim() && s.isWellFormed() && text.includes(s)))) {
      throw new Error("重复、无效或脱离原文的标注");
    }
    index.set(text, { kind, roles });
  }
  return text => index.get(text);
}

// A unique question term distinguishes candidates better than a term
// present in every option. Never estimate contrast using hidden sentences.
export function scoreTerms(examples) {
  const questions = Object.values(examples).flat().map(([q]) => grams(q));
  const frequency = counts(questions);
  const rarity = t => Math.log((questions.length + 1) / (1 + (frequency.get(t) ?? 0)));
  return (query, sentences) => {
    const terms = grams(normalize(query).replace(gap, " "));
    const sources = sentences.map(grams);
    const seen = counts(sources);
    const weights = [...terms].map(t => {
      const contrast = (sources.length + 1) / (1 + (seen.get(t) ?? 0));
      // Cap the penalty for a term absent from the entire shortlist.
      return [t, rarity(t) * Math.min(2, contrast) / [...t].length];
    });
    const total = weights.reduce((n, [, w]) => n + w, 0);
    return sources.map((source, index) => {
      const shared = weights.filter(([t]) => source.has(t));
      const covered = shared.reduce((n, [, w]) => n + w, 0);
      return { index, score: total && shared.length >= 2 ? covered / total : 0 };
    });
  };
}

export const minimumCoverage = 0.62;

function strongest(rows) {
  const [first, next] = rows.toSorted((a, b) => b.score - a.score);
  if (!first || first.score < minimumCoverage || first.score - (next?.score ?? 0) < 0.08) return null;
  return first.index;
}

function matches(a, b) {
  if (!b) return false;
  const [short, long] = [normalize(a), normalize(b)].sort((x, y) => x.length - y.length);
  return short === long || ([...short].length >= 2 && 2 * short.length >= long.length && long.includes(short));
}

// Even when ignoring roles, each provided field may satisfy only one
// requirement. There are at most five, including both directed endpoints.
export function covers(required, offered, bound) {
  if (!required.some(Boolean)) return false;
  function assign(i, used) {
    if (i === required.length) return true;
    if (required[i] === null) return assign(i + 1, used);
    return offered.some((span, j) => (!bound || j === i) && !used.includes(j) &&
      matches(required[i], span) && assign(i + 1, [...used, j]));
  }
  return assign(0, []);
}

export function roleSelector(examples, questionFrame, sentenceFrame) {
  const score = scoreTerms(examples);
  return (query, sentences) => {
    const rows = score(query, sentences);
    const raw = strongest(rows);
    const q = questionFrame(query);
    const frames = sentences.map(text => sentenceFrame(text));
    const eligible = rows.filter(({ index }) => q && q.kind !== "其他" && frames[index]?.kind === q.kind);
    const check = bound => strongest(eligible.filter(({ index }) =>
      covers(q.roles, frames[index].roles, bound)));
    return { raw, typed: strongest(eligible), unbound: check(false), roles: check(true) };
  };
}
