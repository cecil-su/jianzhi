import { destination, name, sensitive, type Checked, type ReadView, type Route } from "@jianzhi/protocol";
import { z } from "zod";

export const instant = z.iso.datetime({ offset: true }).refine(s => Number.isFinite(Date.parse(s)))
  .transform(s => new Date(s).toISOString());
export const citation = z.strictObject({
  source: name, scope: name, instance: name, ref: name, sequence: z.int().positive(), eventKey: name,
});
export const candidate = z.strictObject({
  domain: z.enum(["personal", "business", "agent"]),
  kind: z.enum(["observation", "inference"]),
  text: z.string().max(4096).refine(s => !!s.trim() && !s.includes("\0")),
  evidence: citation,
  basedOn: z.strictObject({ id: name, version: z.int().positive() }).optional(),
  interval: z.strictObject({ from: instant, until: instant }).refine(v => v.from < v.until).optional(),
}).refine(v => !v.basedOn || v.kind === "inference");

export function cutoff(at?: string) {
  if (at === undefined) return new Date().toISOString();
  const parsed = instant.safeParse(at);
  if (!parsed.success || parsed.data > new Date().toISOString()) throw new Error("回放需要包含时区且不晚于当前的时点。");
  return parsed.data;
}

export function check(view: ReadView, route: Route, input: unknown, at: string): Checked {
  destination(route.source, route.scope);
  const parsed = candidate.safeParse(input);
  if (!parsed.success || sensitive.test(JSON.stringify(parsed.data))) throw new Error("认知候选格式无效或疑似包含凭据。");
  const { evidence, text, kind } = parsed.data;
  const row = view.rows.find(r => r.ref === evidence.ref && r.visibleAt <= at && r.learnedAt <= at);
  if (route.source !== evidence.source || route.scope !== evidence.scope || view.instance !== evidence.instance ||
      !row || row.kind === "removed" || row.sequence !== evidence.sequence || row.eventKey !== evidence.eventKey) {
    throw new Error("依据不在当前范围、当时不可见或已被修订。");
  }
  if (kind === "observation" && view.body(row.id) !== text) throw new Error("观察必须保留完整原文。");
  // Neither a local note nor an imported kind authenticates the speaker.
  return { ...parsed.data, speaker: route.source === "local" ? "unverified" : "external",
    author: kind === "observation" ? "record" : "ai" };
}
