export function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase();
}

// Index overlapping pairs for Chinese and identifiers. Only search for a
// necessary subset of the pairs; always verify the whole literal in the body.
export function pairs(text: string) {
  const terms = new Set<string>();
  for (const word of normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []) {
    let last = "";
    for (const char of word) {
      if (last) terms.add(last + char);
      last = char;
    }
  }
  return [...terms];
}
