// Offline, synthetic-only. No passage identifiers or answers are features.
// Both projections are learned from the same ordering of example categories.
import { normalize } from "@jianzhi/protocol";

export function grams(text) {
  const terms = new Set();
  for (const word of normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []) {
    const chars = [...word];
    for (const [i, char] of chars.entries()) {
      terms.add(char);
      if (i) terms.add(chars[i - 1] + char);
    }
  }
  return terms;
}

export function counts(sets) {
  const freq = new Map();
  for (const set of sets) {
    for (const term of set) freq.set(term, (freq.get(term) ?? 0) + 1);
  }
  return freq;
}

const sum = values => values.reduce((total, x) => total + x, 0);
const dot = (a, b) => sum(a.map((v, i) => v * b[i]));

// Estimate how much more often a feature occurs in this information type
// than outside it. Ignore singletons. Squaring downweights weak associations.
function projection(classes, side) {
  const features = text => grams(text.replace(/[0-9０-９零一二三四五六七八九十百千万两]+/gu, "0"));
  const sets = classes.map(rows => rows.map(pair => features(pair[side])));
  const all = sets.flat();
  const total = counts(all);
  const vectors = sets.map(group => {
    const weights = new Map();
    for (const [term, n] of counts(group)) {
      if (n < 2) continue;
      const contrast = n / group.length - (total.get(term) - n) / (all.length - group.length);
      if (contrast > 0) weights.set(term, contrast ** 2);
    }
    return weights;
  });
  return text => {
    const terms = [...features(text)];
    const raw = vectors.map(v => sum(terms.map(t => v.get(t) ?? 0)));
    // Leave some mass unassigned so weak or absent cues can abstain.
    const scale = 0.1 + sum(raw);
    return raw.map(score => score / scale);
  };
}

// If the cutoff splits a tie, withhold the entire tied block. Never let
// insertion order or an opaque citation decide which candidate survives.
function highest(rows, limit, key) {
  const sorted = [...rows].sort((a, b) => b[key] - a[key]);
  const cutoff = sorted[limit]?.[key] ?? 0;
  return sorted.slice(0, limit).filter(row => row[key] > cutoff);
}

function choose(rows, key, floor) {
  const [first, next] = [...rows].sort((a, b) => b[key] - a[key]);
  if (!first || first.bytes > 4096 || first.lexical < 0.08 || first[key] < 0.15 ||
      first[key] - Math.max(floor, next?.[key] ?? 0) < 0.03) return null;
  return first;
}

export function createSearch(examples) {
  const classes = Object.values(examples);
  const documents = classes.flat(2).map(grams);
  const frequency = counts(documents);
  const weight = t => 1 + Math.log((1 + documents.length) / (1 + (frequency.get(t) ?? 0)));
  const mass = terms => sum([...terms].map(weight));
  const question = projection(classes, 0);
  const answer = projection(classes, 1);

  return (query, passages) => {
    const terms = grams(query);
    const q = question(query);
    const queryMass = mass(terms);
    const rows = passages.map(({ text, evidence }) => {
      const body = grams(text);
      const norm = Math.sqrt(queryMass * mass(body));
      const lexical = norm ? mass(terms.intersection(body)) / norm : 0;
      return { evidence, bytes: Buffer.byteLength(text), lexical, text };
    });
    const [first] = highest(rows, 1, "lexical");
    const shortlist = highest(rows, 3, "lexical");
    const floor = Math.max(0, ...rows.filter(row => !shortlist.includes(row)).map(row => row.lexical));
    const pool = shortlist.map(({ text, ...row }) => {
      const match = dot(q, answer(text));
      return { ...row, match, aligned: row.lexical + 0.3 * match };
    });
    const lexical = choose(pool, "lexical", floor);
    const [top] = highest(pool, 1, "aligned");
    const aligned = choose(pool, "aligned", floor);
    const supported = aligned && aligned.match >= 0.1 ? aligned : null;
    return { first: first?.evidence ?? null, reordered: top?.evidence ?? null,
      pool: pool.map(p => p.evidence), lexical, aligned, supported };
  };
}
