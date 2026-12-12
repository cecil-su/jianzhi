// Synthetic experiment only. No runtime imports this fallback.
import { destination, normalize } from "@jianzhi/protocol";

function pairs(text) {
  const terms = new Set();
  for (const word of normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []) {
    const letters = [...word];
    for (let i = 1; i < letters.length; i++) terms.add(letters[i - 1] + letters[i]);
  }
  return terms;
}

// Require at least two shared bigrams and one third of the distinct query
// bigrams. Defer ties. No dictionary, question-specific terms or model calls.
export function fallback(storage, home, query) {
  const terms = pairs(query);
  const threshold = Math.max(2, Math.ceil(terms.size / 3));
  return storage.read(home, destination(), null, view => {
    const seen = new Set();
    let best = 0, match = null;
    for (const row of view.rows) {
      if (seen.has(row.ref)) continue;
      seen.add(row.ref);
      if (row.kind !== "experience") continue;
      const body = view.body(row.id);
      const overlap = terms.intersection(pairs(body)).size;
      if (overlap < threshold || overlap < best) continue;
      const bytes = Buffer.byteLength(body);
      match = overlap === best || bytes > 4096 ? null :
        { evidence: { ref: row.ref, sequence: row.sequence }, bytes };
      best = overlap;
    }
    return match;
  });
}
