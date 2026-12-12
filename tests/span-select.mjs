// Synthetic replay only. All offsets refer to the unmodified UTF-16 source.
// A masked sentence disappears from scoring, never from the original citation.
import { normalize } from "@jianzhi/protocol";

export function splitSentences({ text, evidence }) {
  return Array.from(text.matchAll(/[^。！？!?\r\n]+[。！？!?]?/gu), m => ({
    text: m[0], evidence, start: m.index, end: m.index + m[0].length,
  }));
}

const units = text => normalize(text).match(/[\p{L}\p{N}]/gu) ?? [];
export const gap = /什么时候|什么地方|什么时间|什么颜色|什么|哪[里儿位个种天边处站]|多少|多[长高大久远重]|几[点时]|谁|哪|几|啥|怎么|如何/u;

// Weighted longest common subsequence. Repeated letters cannot use the
// same occurrence twice. These inputs are bounded, single sentences.
function ordered(query, source, weight) {
  const best = new Float64Array(source.length + 1);
  for (const token of query) {
    let prior = 0;
    for (const [i, char] of source.entries()) {
      const next = best[i + 1];
      best[i + 1] = token === char ? prior + weight(token) : Math.max(best[i], next);
      prior = next;
    }
  }
  return best.at(-1);
}

// Score only the question's context. In the reader arm, the proposed
// answer may not also count as the evidence for that context.
function compare(query, frequencies, size) {
  const word = gap.exec(query);
  const left = units(word ? query.slice(0, word.index) : query);
  const right = units(word ? query.slice(word.index + word[0].length) : "");
  const all = [...left, ...right];
  const weight = ch => Math.log((size + 1) / (1 + (frequencies.get(ch) ?? 0)));
  const total = all.reduce((n, ch) => n + weight(ch), 0);
  return (sentence, answer) => {
    if (all.length < 2 || !total) return 0;
    const prefix = units(answer ? sentence.slice(0, answer.start) : sentence);
    const suffix = answer ? units(sentence.slice(answer.end)) : [];
    const text = [...prefix, ...suffix];
    const present = new Set(text);
    const overlap = all.reduce((n, ch) => n + (present.has(ch) ? weight(ch) : 0), 0);
    const sequence = ordered(all, text, weight);
    const anchored = word && answer
      ? ordered(left, prefix, weight) + ordered(right, suffix, weight) : sequence;
    return (overlap + sequence + anchored) / (3 * total);
  };
}

function strongest(candidates, score) {
  const [best, runner] = candidates.map(item => ({ item, value: score(item) }))
    .sort((a, b) => b.value - a.value);
  if (!best || best.value < 0.62 || best.value - (runner?.value ?? 0) < 0.08) return null;
  return best.item;
}

export function spanSelector(search, reader, examples) {
  const questions = Object.values(examples).flat().map(([q]) => q);
  const frequencies = new Map();
  for (const q of questions) {
    for (const ch of new Set(units(q))) frequencies.set(ch, (frequencies.get(ch) ?? 0) + 1);
  }
  return (query, passages) => {
    const parts = passages.map(splitSentences);
    const all = parts.flat();
    const score = compare(query, frequencies, questions.length);
    // One extraction per sentence, independent of its competitors and of
    // which sentence is hidden in any given run.
    const values = new Map(all.map(s => [s, reader(query, s.text)]));
    function cite(sentence) {
      if (!sentence) return null;
      const { start, end, evidence } = sentence;
      const answer = values.get(sentence);
      return { evidence, start, end, answer: answer && {
        start: start + answer.start, end: start + answer.end,
      } };
    }

    function run(omit) {
      const projected = passages.map((p, i) => ({
        evidence: p.evidence,
        text: omit && parts[i].includes(omit) ? p.text.slice(0, omit.start) + p.text.slice(omit.end) : p.text,
      }));
      const { aligned, pool } = search(query, projected);
      const allowed = new Set(projected.filter(p => pool.includes(p.evidence) &&
        Buffer.byteLength(p.text) <= 4096).map(p => p.evidence));
      const candidates = all.filter(s => s !== omit && allowed.has(s.evidence));
      const options = candidates.map(s => ({ text: s.text, evidence: s }));
      const inside = options.filter(({ evidence: s }) => s.evidence === aligned?.evidence);
      const document = search(query, inside).first;
      // Give all sentence-level methods the same lexical shortlist.
      const local = search(query, options);
      const sentence = local.aligned?.evidence;
      const context = strongest(local.pool, s => score(s.text, null));
      const verified = strongest(local.pool, s => {
        const value = values.get(s);
        return value ? score(s.text, value) : 0;
      });
      return {
        pool: [...allowed], shortlist: local.pool.map(cite),
        choices: { document: cite(document), sentence: cite(sentence),
          context: cite(context), verified: cite(verified) },
      };
    }

    // Mask every possible sentence before any outcomes are read. Match on
    // the original immutable event and offsets, never on a case position.
    return { full: run(null), hidden: all.map(s => ({
      omitted: cite(s), ...run(s),
    })) };
  };
}
