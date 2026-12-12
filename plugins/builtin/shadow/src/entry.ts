import { canonical, turnFields, userText } from "@jianzhi/kernel";
import { createHash } from "node:crypto";
import { name, sensitive } from "@jianzhi/protocol";
import { z } from "zod";

export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const split = z.enum(["regression", "independent"]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const grant = z.strictObject({
  ...turnFields, id: name, scope: name, split, allow: z.literal("local.shadow"),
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
  const text = userText(permit, envelope);
  if (text === null) return null;
  const { agent, session, branch, turn } = permit;
  const query = canonical(text);
  return { permit, query, queryHash: hash(query), turnHash: hash(JSON.stringify([agent, session, branch, turn])) };
}
