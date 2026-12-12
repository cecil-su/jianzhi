// One request per process. No import of the host, Cordis or a vendor SDK.
type AsyncResult<T> = T | Promise<T>;

export type ModelRequest = {
  version: 1;
  model: { provider: string; id: string } | null;
  prompt: string;
};

export type SourceRequest = {
  scope: string;
  cursor: { instance: string; revision: number; sequence: number; digest: string } | null;
  options: Record<string, unknown>;
};

export type Snapshot = {
  version: 1;
  instance: string;
  revision: number;
  events: Array<{
    key: string;
    occurredAt: string;
    availableAt?: string;
    entries: Array<{ ref: string; kind: string; body: string; related?: string[] }>;
  }>;
};

export interface Handlers {
  "model.generate"?: (input: ModelRequest) => AsyncResult<{ text: string; tokens?: number }>;
  "source.experience"?: (input: SourceRequest) => AsyncResult<Snapshot | null>;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function dispatch(handlers: Handlers, data: unknown) {
  if (!object(data) || data.protocolVersion !== 1 || !object(data.input)) throw new Error();
  const input = data.input;
  if (data.capability === "model.generate" && handlers["model.generate"]) {
    const { model, prompt } = input;
    if (input.version !== 1 || typeof prompt !== "string" || !prompt.trim() || prompt.length > 32768) throw new Error();
    if (model !== null && (!object(model) || typeof model.provider !== "string" || typeof model.id !== "string")) {
      throw new Error();
    }
    const response = await handlers["model.generate"](input as ModelRequest);
    return { version: 1, text: response.text, tokens: response.tokens };
  }
  if (data.capability === "source.experience" && handlers["source.experience"]) {
    const { scope, options, cursor } = input;
    if (typeof scope !== "string" || !scope || !object(options)) throw new Error();
    if (cursor !== null && (!object(cursor) || typeof cursor.instance !== "string" ||
        !Number.isSafeInteger(cursor.revision) || !Number.isSafeInteger(cursor.sequence) ||
        typeof cursor.digest !== "string")) throw new Error();
    const result = await handlers["source.experience"](input as SourceRequest);
    if (result === null && cursor !== null) return { version: 1, unchanged: true };
    if (!result) throw new Error();
    return result;
  }
  throw new Error();
}

export async function serve(handlers: Handlers): Promise<void> {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 1024 * 1024) throw new Error();
      chunks.push(chunk);
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    console.log(JSON.stringify(await dispatch(handlers, JSON.parse(raw))));
  } catch {
    console.error("插件请求无效或执行失败。");
    process.exitCode = 1;
  }
}
