import { name, normalize, sensitive, type ContinuityView, type HistoryPage } from "@jianzhi/protocol";
import { z } from "zod";

const options = z.strictObject({
  order: z.enum(["older", "newer"]).default("older"),
  start: name.optional(),
  head: z.int().positive().optional(),
  kind: name.optional(),
  query: z.string().trim().min(1).max(256).transform(normalize).optional(),
  limit: z.int().min(1).max(40).default(12),
  chars: z.int().min(1).max(8000).default(160),
  offset: z.int().min(0).max(262143).default(0),
}).refine(o => !o.offset || (o.start && o.limit === 1 && o.head !== undefined));

// Leave space for the envelope and next ref inside Pi's 64 KiB tool budget.
// Even 8000 control characters escaped as JSON fit in a single entry.
const recordsBudget = 60 * 1024;

export function historyPage(view: ContinuityView, input: unknown): HistoryPage {
  const parsed = options.safeParse(input);
  if (!parsed.success || sensitive.test(JSON.stringify(parsed.data))) {
    throw new Error("查阅参数无效；分段续读需要 start、head 和 limit=1。");
  }
  const { start, order, kind, query, limit, chars, offset, head } = parsed.data;
  const page: HistoryPage = { status: "empty", head: view.position.sequence, next: null, records: [] };
  const invalid = (): HistoryPage => ({ ...page, status: "invalidated" });
  if (head !== undefined && head !== page.head) return invalid();

  // Select current revisions before reversing, filtering or seeking. Multiple
  // records can share one sequence, so use the first unreturned ref as cursor.
  const seen = new Set<string>();
  const current = view.rows.filter(row => {
    if (row.visibleAt > view.now || row.learnedAt > view.now) throw new Error("经历时间异常。");
    if (seen.has(row.ref)) return false;
    seen.add(row.ref);
    return row.kind !== "removed";
  });
  if (order === "newer") current.reverse();
  const first = start === undefined ? 0 : current.findIndex(r => r.ref === start);
  if (first < 0) return invalid();

  let remaining = recordsBudget;
  for (let i = first; i < current.length; i++) {
    const row = current[i]!;
    if (kind && row.kind !== kind) {
      if (offset && i === first) return invalid();
      continue;
    }
    const body = view.body(row.id);
    const normalized = normalize(body);
    if (sensitive.test(normalized) || !body.isWellFormed() || body.includes("\0")) {
      throw new Error("经历正文无法安全交付。");
    }
    if (query && !normalized.includes(query)) {
      if (offset && i === first) return invalid();
      continue;
    }
    if (page.records.length === limit) {
      page.next = row.ref;
      break;
    }
    const points = Array.from(body);
    const begin = i === first ? offset : 0;
    if (begin >= points.length) return invalid();
    const { ref, sequence, kind: type, occurredAt } = row;
    const record = {
      ref, sequence, kind: type, occurredAt,
      text: points.slice(begin, begin + chars).join(""),
      nextOffset: begin + chars < points.length ? begin + chars : null,
    };
    remaining -= Buffer.byteLength(JSON.stringify(record)) + 1;
    if (remaining < 0) {
      page.next = ref;
      break;
    }
    page.records.push(record);
  }
  if (page.records.length) page.status = "ready";
  if (sensitive.test(JSON.stringify(page))) throw new Error("查阅结果疑似含凭据。");
  return page;
}
