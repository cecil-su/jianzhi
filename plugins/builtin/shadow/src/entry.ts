import { createHash } from "node:crypto";
import { name, normalize, sensitive } from "@jianzhi/protocol";
import { z } from "zod";

export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const canonical = (text: string) => normalize(text).trim().replace(/\s+/gu, " ");
export const split = z.enum(["regression", "independent"]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const context = { agent: name, session: name, branch: name, turn: name };
const grant = z.strictObject({
  ...context, id: name, scope: name, split, allow: z.literal("local.shadow"), userHash: digest,
});
const message = z.strictObject({
  ...context, version: z.literal(1),
  parts: z.array(z.strictObject({
    kind: z.enum(["user", "injected", "history", "derived"]),
    text: z.string().max(16384),
  })).min(1).max(32),
});
export const grade = z.strictObject({
  id: name, scope: name, seal: digest,
  outcome: z.union([z.literal("silent"), z.literal("unknown"), z.strictObject({
    ref: name, sequence: z.int().positive(),
  })]),
});

export function checked<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success || sensitive.test(JSON.stringify(parsed.data))) throw new Error("影子评估参数无效或疑似含凭据。");
  return parsed.data;
}

// The trusted host binds its active branch and an independently obtained
// digest of the actual user text. An envelope cannot opt itself in.
export function accept(request: unknown, envelope: unknown) {
  const permit = checked(grant, request);
  const parsed = message.safeParse(envelope);
  if (!parsed.success) throw new Error("请检查入口协议版本和片段来源。");
  const { agent, session, branch, turn, parts } = parsed.data;
  if (agent !== permit.agent || session !== permit.session || branch !== permit.branch || turn !== permit.turn) {
    throw new Error("入口、会话、分支或轮次与本次许可不符。");
  }
  const users = parts.filter(p => p.kind === "user");
  if (!users.length) return null;
  const text = users[0]!.text;
  if (users.length !== 1 || !text.isWellFormed() || hash(text) !== permit.userHash) throw new Error("无法核对单条用户输入。");
  const query = canonical(text);
  if (!query || query.length > 256 || text.includes("\0") || sensitive.test(text) || sensitive.test(query)) {
    throw new Error("检索词无效或疑似含凭据。");
  }
  return { permit, query, queryHash: hash(query), turnHash: hash(JSON.stringify([agent, session, branch, turn])) };
}
