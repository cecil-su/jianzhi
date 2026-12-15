import { createHash } from "node:crypto";
import { defineComponent } from "@jianzhi/kernel";
import { destination, name, sensitive, type Continuity, type ContinuityView, type Handoff,
  type ResumePacket, type ResumeResult, type Route, type Storage } from "@jianzhi/protocol";
import { z } from "zod";
import { episodeService } from "./episodes.js";
import { historyPage } from "./history.js";
import { evidence, reviewedBasis, reviewPage } from "./review.js";

const maxBytes = 1024 * 1024;
const input = z.strictObject({
  version: z.literal(1), basis: z.string().regex(/^[0-9a-f]{64}$/),
  agent: name, session: name,
  summary: z.string().trim().min(1).max(8192).refine(s => s.isWellFormed() && !s.includes("\0")),
});
const limited = { status: "limited", bytes: 0, packet: null } as const;

function snapshot(route: Route, view: ContinuityView) {
  const { previous, position, headKey, rows } = view;
  const through = previous?.through ?? 0;
  const heads = new Map<string, number>();
  let invalidated = false;
  for (const r of rows) {
    if (r.visibleAt > view.now || r.learnedAt > view.now) throw new Error("经历时间异常。");
    const latest = heads.get(r.ref);
    if (latest === undefined) heads.set(r.ref, r.sequence);
    // Prior summaries cover the whole prefix. A revision or removal of any
    // covered reference invalidates the summary, not just the matching line.
    else if (r.sequence <= through && latest > through) invalidated = true;
  }
  if (!heads.size) throw new Error("该范围尚无可整理的记录。");

  const pending = rows.filter(r => r.sequence === heads.get(r.ref) && (invalidated || r.sequence > through)).reverse();
  const state = !previous ? "initial" : invalidated ? "invalidated" : pending.length ? "review" : "unchanged";
  // Bind the snapshot, not a permission. A competing contribution can change
  // the basis even if the source cursor did not move.
  const basis = createHash("sha256").update(JSON.stringify([
    "resume/v1", route.source, route.scope, position, headKey, previous, ...(view.access ? [view.access] : []),
  ])).digest("hex");
  const header: Omit<ResumePacket, "records"> = {
    version: 1, ...route, instance: position.instance, sequence: position.sequence, eventKey: headKey,
    basis, state, previous: invalidated ? null : previous,
  };
  if (sensitive.test(JSON.stringify(header)) || (header.previous && sensitive.test(header.previous.summary.normalize("NFKC")))) {
    throw new Error("交接资料疑似含凭据，已停止。");
  }
  return { header, pending };
}

function prepare(view: ContinuityView, { header, pending }: ReturnType<typeof snapshot>, budget: number): ResumeResult {
  const packet: ResumePacket = { ...header, records: [] };
  let bytes = Buffer.byteLength(JSON.stringify(packet));
  for (const row of pending) {
    const item = evidence(view, row);
    bytes += Buffer.byteLength(JSON.stringify(item)) + (packet.records.length ? 1 : 0);
    if (bytes > budget) return limited;
    packet.records.push(item);
  }
  return bytes > budget ? limited : { status: "ready", bytes, packet };
}

function service(log: NonNullable<Storage["continuity"]>): Continuity {
  return {
    history(home, target, options = {}) {
      destination(target.source, target.scope);
      return log(home, target, "read", view => historyPage(view, options));
    },
    resume(home, target, bytes = 16384) {
      const route = destination(target.source, target.scope);
      if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxBytes) {
        throw new Error("接续预算应为 1–1048576 字节。");
      }
      return log(home, target, "read", view => prepare(view, snapshot(route, view), bytes));
    },
    review(home, target, after) {
      const route = destination(target.source, target.scope);
      return log(home, target, "read", view => {
        const { header, pending } = snapshot(route, view);
        return reviewPage(view, header, pending, after);
      });
    },
    contribute(home, target, value) {
      const route = destination(target.source, target.scope);
      const parsed = input.safeParse(value);
      if (!parsed.success || sensitive.test(parsed.data.summary.normalize("NFKC")) || sensitive.test(JSON.stringify(parsed.data))) {
        throw new Error("贡献格式无效或疑似含凭据，请检查版本、位置、署名和摘要。");
      }
      const { agent, session, summary, basis } = parsed.data;
      return log(home, target, "write", view => {
        const current = snapshot(route, view);
        const { header, pending } = current;
        // Never accept a legacy full-packet fingerprint for an oversized snapshot.
        const valid = basis === header.basis ? prepare(view, current, maxBytes).status === "ready"
          : basis === reviewedBasis(view, header, pending);
        if (!valid) throw new Error("经历或交接已变化，请重新接续并复核。");
        const item: Handoff = {
          revision: (view.previous?.revision ?? 0) + 1, agent, session, summary,
          through: header.sequence, eventKey: header.eventKey, savedAt: view.now,
        };
        view.append(item);
        return item;
      });
    },
  };
}

export const continuity = defineComponent({
  name: "continuity",
  inject: ["storage"],
  apply(ctx) {
    if (!ctx.storage.continuity) return;
    const log = ctx.storage.continuity.bind(ctx.storage);
    ctx.provide("continuity", service(log));
    ctx.provide("episodes", episodeService(log));
  },
});
