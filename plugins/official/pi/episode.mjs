import { sensitive } from "@jianzhi/protocol";

// Input-only stays the default. A tool's name grants access only to its
// successful text result, never to arguments, details or nested calls.
export function recording(record = "input", tools, access) {
  if (record === "input" && tools === undefined) return null;
  if (record !== "dialogue" || access === "read") throw new Error("请核对采集模式。");
  const names = tools === undefined ? [] : tools.split(",").map(s => s.trim());
  if (names.length > 16 || names.some(n => !/^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(n) ||
      /^(?:jianzhi_|codemode$)/i.test(n) || sensitive.test(n))) throw new Error("请核对工具名单。");
  return new Set(names);
}

function textOf(message, limit) {
  const text = message.content.filter(c => c.type === "text").map(c => c.text).join("\n");
  if (!text.trim() || Buffer.byteLength(text) > limit || !text.isWellFormed() || text.includes("\0") ||
      sensitive.test(text.normalize("NFKC"))) return undefined;
  return text;
}

// A single user request can span many model turns. Keep only entry IDs until
// settlement, so a tool round cannot invalidate a basis still in use by Pi.
export function observeTurn(episode, event, allowed) {
  if (event.outcome !== "completed" || !["stop", "toolUse"].includes(event.message.stopReason)) {
    episode.answer = undefined;
    episode.tools = [];
    return;
  }
  episode.answer = event.messageEntryId;
  episode.finished = event.message.stopReason === "stop" && !event.toolResults.length;
  if (!allowed.size || event.toolResultEntryIds.length !== event.toolResults.length) return;
  const calls = new Map(event.message.content.filter(c => c.type === "toolCall").map(c => [c.id, c.name]));
  for (const [i, result] of event.toolResults.entries()) {
    if (episode.tools.length >= 16) break;
    if (result.isError === false && allowed.has(result.toolName) && calls.get(result.toolCallId) === result.toolName) {
      episode.tools.push({ id: event.toolResultEntryIds[i], name: result.toolName, call: result.toolCallId });
    }
  }
}

export function collectEpisode(episode, session, manager) {
  const answer = manager.getEntry(episode.answer);
  if (answer?.type !== "message" || answer.message.role !== "assistant") return;
  const body = textOf(answer.message, 16384);
  if (!body) return;
  const user = session + ":" + episode.input;
  const entries = [];
  let remaining = 8192;
  for (const { id, name, call } of episode.tools) {
    const result = manager.getEntry(id)?.message;
    if (result?.role !== "toolResult" || result.isError !== false || result.toolName !== name ||
        result.toolCallId !== call || result.content.some(c => c.type !== "text")) continue;
    const text = textOf(result, Math.min(4096, remaining));
    if (!text) continue;
    remaining -= Buffer.byteLength(text);
    entries.push({ ref: session + ":" + id, kind: "tool:" + result.toolName, body: text, related: [user] });
  }
  const key = session + ":" + answer.id;
  entries.push({ ref: key, kind: "assistant", body, related: [user, ...entries.map(e => e.ref)] });
  return { key, occurredAt: answer.timestamp, entries };
}
