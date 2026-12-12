import { isDeepStrictEqual } from "node:util";
import { name, type Assessor, type EvidencePacket, type Retrieval, type Storage } from "@jianzhi/protocol";
import { z } from "zod";
import { questionFor, requestFields, snapshot } from "./context.js";
import { maxResults } from "./select.js";

const request = z.strictObject({
  ...requestFields, allow: z.literal("local.assess"), model: name, timeoutMs: z.int().positive().max(60000),
});
const judgment = z.strictObject({
  status: z.enum(["supported", "conflict", "insufficient"]),
  quotes: z.array(z.strictObject({
    index: z.int().nonnegative(),
    quote: z.string().max(4096).refine(s => s.isWellFormed() && !!s.trim()),
  })).max(maxResults),
});

// Validate provenance only. Even a literal quote can be irrelevant.
function verify(packet: EvidencePacket, raw: unknown) {
  const { status, quotes } = judgment.parse(raw);
  if (new Set(quotes.map(q => q.index)).size !== quotes.length ||
      (status === "insufficient") !== (quotes.length === 0) ||
      (status === "conflict" && quotes.length < 2)) throw new Error();
  return { status, quotes: quotes.map(({ index, quote }) => {
    const source = packet.records[index];
    if (!source?.text.includes(quote)) throw new Error();
    return { evidence: source.evidence, quote };
  }) };
}

async function invoke(assess: Assessor["assess"], packet: EvidencePacket, signal: AbortSignal) {
  let stop!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(new Error());
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    signal.throwIfAborted();
    const raw = await Promise.race([aborted, assess(structuredClone(packet), signal)]);
    return verify(packet, raw);
  } catch {
    throw new Error("证据评估中断、超时或返回无效，未保存或重试。");
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export function assessment(storage: Storage, lifetime: AbortSignal): Retrieval["assess"] {
  return async (home, grant, envelope, provider, policy) => {
    const parsed = request.safeParse(grant);
    if (!parsed.success || !policy?.signal || !provider?.assess) throw new Error("证据评估请求无效。");
    const spec = parsed.data;
    const question = questionFor(spec, envelope);
    if (!question) return { ignored: true };

    const { model, assess } = provider;
    const { signal, permits } = policy;
    const unchanged = () => !lifetime.aborted && !signal.aborted && policy.signal === signal &&
      policy.permits === permits && model === spec.model && provider.model === model && provider.assess === assess;
    function authorize() {
      try {
        if (unchanged() && permits.call(policy, structuredClone(spec)) === true && unchanged()) return;
      } catch {
        // Policy details are private to the host.
      }
      throw new Error("证据评估未获本次许可或许可已失效。");
    }

    authorize();
    const before = snapshot(storage, home, spec, question);
    const { packet, status, bytes } = before.delivery;
    if (!packet) return { status, calls: 0, bytes: 0 };

    // One explicitly authorized call. No storage transaction is live while
    // the provider runs. A cancellation or late result cannot change state.
    const timer = new AbortController();
    const deadline = performance.now() + spec.timeoutMs;
    const handle = setTimeout(() => timer.abort(), spec.timeoutMs);
    try {
      const combined = AbortSignal.any([signal, lifetime, timer.signal]);
      const result = await invoke(assess.bind(provider), packet, combined);
      authorize();
      if (combined.aborted || performance.now() >= deadline ||
          !isDeepStrictEqual(before, snapshot(storage, home, spec, question))) {
        throw new Error("评估超时或依据已变化，已丢弃结果。");
      }
      return { ...result, calls: 1, bytes };
    } finally {
      clearTimeout(handle);
    }
  };
}
