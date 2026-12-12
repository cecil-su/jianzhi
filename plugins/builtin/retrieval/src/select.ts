import { normalize, type ReadView, type RecordInfo } from "@jianzhi/protocol";

export const maxResults = 20;

// Both recall and the context builder start with the same literal matches.
// Only the newest matching revision per reference can be a starting point.
export function select(view: ReadView, query: string, isRef = false) {
  const needle = normalize(query.trim());
  if (!needle || needle.length > 256) throw new Error("检索内容需要 1–256 个字符。");
  const candidates = isRef ? null : view.candidates(needle);
  const latest = new Map<string, RecordInfo>();
  const direct = new Map<string, RecordInfo>();
  for (const row of view.rows) {
    if (!latest.has(row.ref)) latest.set(row.ref, row);
    if (row.kind === "removed" || direct.has(row.ref)) continue;
    if (isRef ? row.ref === query.trim() :
        ((!candidates || candidates.has(row.id)) && normalize(view.body(row.id)).includes(needle))) {
      direct.set(row.ref, row);
    }
  }
  return { latest, direct };
}

// Expand one hop, in both directions, along explicit current links only.
export function* neighbours(latest: Map<string, RecordInfo>, active: RecordInfo[]) {
  const refs = new Set(active.map(r => r.ref));
  const related = new Set(active.flatMap(r => r.related));
  for (const row of latest.values()) {
    if (row.kind === "removed") continue;
    if (related.has(row.ref) || row.related.some(ref => refs.has(ref))) yield row;
  }
}
