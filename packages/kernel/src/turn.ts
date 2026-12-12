import { createHash } from "node:crypto";
import { name, normalize, sensitive, type TurnBinding } from "@jianzhi/protocol";
import { z } from "zod";

export const canonical = (text: string) => normalize(text).trim().replace(/\s+/gu, " ");
const context = { agent: name, session: name, branch: name, turn: name };
export const turnFields = { ...context, userHash: z.string().regex(/^[a-f0-9]{64}$/) };
const message = z.strictObject({
  ...context, version: z.literal(1),
  parts: z.array(z.strictObject({
    kind: z.enum(["user", "injected", "history", "derived"]),
    text: z.string().max(16384),
  })).min(1).max(32),
});

// The binding is parsed from the trusted host's request, never the envelope.
export function userText(permit: TurnBinding, envelope: unknown) {
  const parsed = message.safeParse(envelope);
  if (!parsed.success) throw new Error("请检查入口协议版本和片段来源。");
  const { agent, session, branch, turn, parts } = parsed.data;
  if (agent !== permit.agent || session !== permit.session || branch !== permit.branch || turn !== permit.turn) {
    throw new Error("入口、会话、分支或轮次与本次许可不符。");
  }
  const users = parts.filter(p => p.kind === "user");
  if (!users.length) return null;
  const text = users[0]!.text;
  if (users.length !== 1 || !text.isWellFormed() ||
      createHash("sha256").update(text).digest("hex") !== permit.userHash) {
    throw new Error("无法核对单条用户输入。");
  }
  const query = canonical(text);
  if (!query || query.length > 256 || text.includes("\0") || sensitive.test(text) || sensitive.test(query)) {
    throw new Error("检索词无效或疑似含凭据。");
  }
  return text;
}
