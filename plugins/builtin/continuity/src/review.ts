import { createHash } from "node:crypto";
import { sensitive, type ContinuityView, type ResumePacket, type ReviewPage } from "@jianzhi/protocol";

type RecordBody = ResumePacket["records"][number];
type Header = Omit<ResumePacket, "records">;
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const hash = (...fields: unknown[]) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const expired = "复核位置无效或已过期，请从首页重新复核。";

// Bound both the escaped text and the list of related references. Concatenating
// the two fields separately in part order restores the original record.
function split(item: RecordBody): RecordBody[] {
  if (size(item) <= 48 * 1024) return [item];
  const { body, related } = item;
  let cut = Math.floor(body.length / 2);
  if (cut && /[\uDC00-\uDFFF]/.test(body[cut]!)) cut--;
  const mid = Math.floor(related.length / 2);
  if (!cut && !mid) throw new Error("单条经历元数据超出预算。");
  return [
    ...split({ ...item, body: body.slice(0, cut), related: related.slice(0, mid) }),
    ...split({ ...item, body: body.slice(cut), related: related.slice(mid) }),
  ];
}

export function evidence(view: ContinuityView, row: ContinuityView["rows"][number]) {
  const { id, ...meta } = row;
  const body = view.body(id);
  if (!body.isWellFormed() || body.includes("\0")) throw new Error("经历正文无法安全交付。");
  const item = { ...meta, body };
  if (sensitive.test(body.normalize("NFKC")) || sensitive.test(JSON.stringify(item))) {
    throw new Error("经历疑似含凭据，已停止。");
  }
  return item;
}

// The chain advances once per whole record, regardless of page boundaries.
// Cursors are consistency checks for trusted local readers, not permissions.
const seed = (basis: string) => hash("review/v1", basis);
const finish = (chain: string) => hash("review/complete", chain);

export function reviewedBasis(view: ContinuityView, header: Header, rows: ContinuityView["rows"]) {
  let chain = seed(header.basis);
  for (const row of rows) chain = hash(chain, evidence(view, row));
  return finish(chain);
}

export function reviewPage(view: ContinuityView, header: Header, rows: ContinuityView["rows"],
    after?: string): ReviewPage {
  const { basis, previous, ...meta } = header;
  let index = 0, part = 0, chain = seed(basis);
  function cursor() {
    return [index, part, chain, hash("review/next", basis, index, part, chain)].join(".");
  }
  if (after !== undefined) {
    if (typeof after !== "string" || !/^\d{1,16}\.\d{1,6}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(after)) throw new Error(expired);
    const fields = after.split(".");
    index = Number(fields[0]);
    part = Number(fields[1]);
    chain = fields[2]!;
    if (index >= rows.length || cursor() !== after) throw new Error(expired);
  }

  const page = { ...meta, ...(after === undefined ? { previous } : {}), records: [] as ReviewPage["records"] };
  // Reserve room for the status, opaque continuation or final basis.
  let bytes = size(page) + 256;
  if (bytes > 60 * 1024) throw new Error("复核头部超出预算。");
  for (; index < rows.length; index++) {
    const item = evidence(view, rows[index]!);
    const chunks = split(item);
    if (part >= chunks.length) throw new Error(expired);
    for (; part < chunks.length; part++) {
      const piece = { ...chunks[part]!, part, parts: chunks.length };
      bytes += size(piece) + 1;
      if (bytes > 60 * 1024) return { ...page, status: "more", next: cursor() };
      page.records.push(piece);
    }
    part = 0;
    chain = hash(chain, item);
  }
  return { ...page, status: "complete", next: null, basis: finish(chain) };
}
