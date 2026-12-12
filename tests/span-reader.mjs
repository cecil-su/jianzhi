// Test-only extractive reader. Preserve original UTF-16 offsets and never
// normalize or generate answer text. Each candidate starts and ends on a
// complete grapheme containing a letter or number.
const segmenter = new Intl.Segmenter("zh", { granularity: "grapheme" });
const words = new Intl.Segmenter("zh", { granularity: "word" });
const numeric = /^[\p{N}零一二三四五六七八九十百千万两半]+$/u;

function candidates(query, sentence) {
  if (query.length > 512 || sentence.length > 256 || !query.isWellFormed() ||
      !sentence.isWellFormed() || !/[\p{L}\p{N}]/u.test(query)) return [];
  const text = sentence.trimEnd().replace(/[。！？!?.]+$/u, "");
  // Keep the decimal point inside numeric spans.
  if (/[。！？!?\r\n\u2028\u2029]|(?<!\p{N})\.|\.(?!\p{N})/u.test(text)) return [];
  const cuts = new Set(Array.from(words.segment(text), part => part.index));
  const chars = Array.from(segmenter.segment(text), ({ index, segment }) => ({
    index, cut: Number(cuts.has(index)), word: /[\p{L}\p{N}]/u.test(segment), repeated: query.includes(segment),
    token: numeric.test(segment) ? "#" : segment,
  }));
  const boundary = { cut: 1, token: "^", repeated: false };
  const result = [];
  for (const [i, a] of chars.entries()) {
    if (!a.word) continue;
    const left = chars[i - 1] ?? boundary;
    let repeats = 0, digits = 0;
    for (let j = i; j < Math.min(i + 24, chars.length); j++) {
      const b = chars[j], right = chars[j + 1] ?? boundary;
      repeats += Number(b.repeated);
      digits += Number(b.token === "#");
      if (!b.word) continue;
      const length = j - i + 1;
      const features = [
        "wordStart:" + a.cut, "wordEnd:" + right.cut,
        "len:" + Math.min(length, 10), "start:" + a.token, "end:" + b.token,
        "before:" + left.token, "after:" + right.token,
        "left:" + left.token + a.token, "right:" + b.token + right.token,
        "begin:" + Number(left.repeated) + Number(a.repeated),
        "finish:" + Number(b.repeated) + Number(right.repeated),
        "shared:" + Math.min(4, repeats), "new:" + Math.min(8, length - repeats),
        "numbers:" + Math.min(3, digits),
      ];
      result.push({ start: a.index, end: right.index ?? text.length, features });
    }
  }
  return result;
}

function best(spans, weights) {
  let selected = null, top = -Infinity;
  for (const span of spans) {
    let score = 0;
    for (const term of span.features) score += weights.get(term) ?? 0;
    if (score > top || (score === top && span.end - span.start < selected.end - selected.start)) {
      selected = span;
      top = score;
    }
  }
  return selected;
}

export function trainReader(examples, answers) {
  const training = [];
  for (const [key, pairs] of Object.entries(examples)) {
    for (const [i, [question, sentence]] of pairs.entries()) {
      const answer = answers[key][i];
      const spans = candidates(question, sentence);
      const gold = spans.find(s => sentence.slice(s.start, s.end) === answer);
      if (!gold || sentence.indexOf(answer) !== sentence.lastIndexOf(answer)) {
        throw new Error("训练答案应为原文中唯一、完整且可定位的短片段。");
      }
      training.push({ spans, gold });
    }
  }
  if (!training.length) throw new Error("缺少短答案示例。");

  // Deterministic averaged structured perceptron. A change at step t is
  // counted in every remaining weight vector. The common divisor cancels.
  const weights = new Map(), votes = new Map();
  const epochs = 8;
  let remaining = epochs * training.length;
  for (let epoch = 0; epoch < epochs; epoch++) {
    for (const { spans, gold } of training) {
      const guess = best(spans, weights);
      if (guess !== gold) {
        for (const [span, delta] of [[gold, 1], [guess, -1]]) {
          for (const term of span.features) {
            weights.set(term, (weights.get(term) ?? 0) + delta);
            votes.set(term, (votes.get(term) ?? 0) + delta * remaining);
          }
        }
      }
      remaining--;
    }
  }
  return (query, sentence) => {
    const selected = best(candidates(query, sentence), votes);
    return selected && { start: selected.start, end: selected.end };
  };
}
