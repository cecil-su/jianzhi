import { z } from "zod";
import type { Audit } from "../adapters/steward.js";

const key = z.string().min(1).max(64);
const common = { id: key, status: z.string(), evidence: z.array(z.string()) };
const work = z.object({
  formatVersion: z.literal(1),
  requirements: z.array(z.object({
    ...common, title: z.string(), acceptanceCriteria: z.string(), result: z.string(), nextStep: z.string(),
  })),
  confirmations: z.array(z.object({
    ...common, requirementIds: z.array(key), question: z.string(), answer: z.string(),
    recommendation: z.string(), impact: z.string(),
  })),
});

export type Entry = { ref: string; kind: string; body: string; related: string[] };
const invalid = "来源快照不完整或格式不兼容，未同步。";
const sensitive = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:Bearer\s+[\w.-]{8,}|gh[pousr]_[\w]{20,}|sk-[\w-]{16,})|(?:密码|password|api[_-]?key|access[_-]?token|cookie|authorization)\s*["']?\s*[:=]\s*\S/i;

// Treat only standalone, same-task citations as links. Free prose and
// references to a different task do not establish a relationship.
function noteRefs(lines: string[], taskId: number) {
  const refs = new Set<string>();
  for (const line of lines) {
    const match = /^(?:#([1-9]\d*)\s+)?note[\s:]+#?([1-9]\d*)$/i.exec(line.trim());
    if (match && (!match[1] || Number(match[1]) === taskId)) refs.add(`note:${match[2]}`);
  }
  return [...refs];
}

function workItems(input: unknown, taskId: number) {
  const parsed = work.safeParse(input);
  if (!parsed.success) throw new Error(invalid);
  const items = new Map<string, Entry>();
  const add = (item: Entry) => {
    if (items.has(item.ref)) throw new Error(invalid);
    items.set(item.ref, item);
  };
  for (const r of parsed.data.requirements) {
    add({
      ref: `requirement:${r.id}`, kind: "requirement", related: noteRefs(r.evidence, taskId),
      body: [r.title, r.status, r.acceptanceCriteria, r.result, r.nextStep, ...r.evidence].filter(Boolean).join("\n"),
    });
  }
  for (const q of parsed.data.confirmations) {
    const related = q.requirementIds.map(k => `requirement:${k}`);
    if (related.some(ref => !items.has(ref))) throw new Error(invalid);
    add({
      ref: `confirmation:${q.id}`, kind: "confirmation", related: [...related, ...noteRefs(q.evidence, taskId)],
      body: [q.question, q.status, q.recommendation && `建议：${q.recommendation}`,
        q.impact && `影响：${q.impact}`, q.answer && `答复：${q.answer}`, ...q.evidence].filter(Boolean).join("\n"),
    });
  }
  return items;
}

// Never backfill an event from the task's present-day description or work.
export function project(snapshot: Audit) {
  const { task } = snapshot;
  const notes = new Map(snapshot.notes.map(n => [n.id, n]));
  const checkpoints = new Map(snapshot.checkpoints.map(c => [c.id, c]));
  if (notes.size !== snapshot.notes.length || checkpoints.size !== snapshot.checkpoints.length ||
      snapshot.history[0]?.changeType !== "task.created") throw new Error(invalid);
  let previous = new Map<string, Entry>();
  let visibleAt = task.createdAt;
  const events = snapshot.history.map(({ id, taskId, sequence, occurredAt, changeType, payload }, index) => {
    if (taskId !== task.id || sequence !== index + 1) throw new Error(invalid);
    if (occurredAt > visibleAt) visibleAt = occurredAt;
    const entries: Entry[] = [];
    if (changeType === "task.noted") {
      const noteId = payload?.noteId;
      const note = typeof noteId === "number" && notes.get(noteId);
      if (!note || note.taskId !== taskId || note.noteType !== payload?.noteType) throw new Error(invalid);
      notes.delete(note.id);
      if (note.createdAt > visibleAt) visibleAt = note.createdAt;
      entries.push({ ref: `note:${note.id}`, kind: note.noteType, body: note.text, related: noteRefs(note.text.split(/\r?\n/), taskId) });
    } else if (changeType === "checkpoint.saved") {
      const cid = payload?.checkpointId;
      const cp = typeof cid === "string" && checkpoints.get(cid);
      if (!cp || cp.taskId !== taskId) throw new Error(invalid);
      checkpoints.delete(cp.id);
      if (cp.createdAt > visibleAt) visibleAt = cp.createdAt;
      entries.push({ ref: `checkpoint:${cp.id}`, kind: "checkpoint", related: [],
        body: [cp.summary, ...cp.completed, ...cp.decisions, ...cp.pending, cp.nextStep, ...cp.risks].filter(Boolean).join("\n") });
    } else if (changeType === "task.work_updated") {
      const next = workItems(payload?.work, taskId);
      for (const [ref, item] of next) {
        if (JSON.stringify(previous.get(ref)) !== JSON.stringify(item)) entries.push(item);
      }
      for (const ref of previous.keys()) {
        if (!next.has(ref)) entries.push({ ref, kind: "removed", body: "", related: [] });
      }
      previous = next;
    } else if (changeType === "task.created" || changeType === "task.retitled") {
      if (typeof payload?.title === "string") {
        entries.push({ ref: "task:title", kind: "title", body: payload.title, related: [] });
      }
    } else if (changeType === "task.updated") {
      const after = z.object({ title: z.string().nullable() }).safeParse(payload?.after);
      if (after.success && Array.isArray(payload?.changedFields) && payload.changedFields.includes("title")) {
        entries.push({ ref: "task:title", kind: after.data.title ? "title" : "removed", body: after.data.title ?? "", related: [] });
      }
    }
    for (const item of entries) {
      if (sensitive.test(item.body) || sensitive.test(item.ref)) {
        throw new Error("资料疑似包含凭据，请先核实并改用脱敏来源。");
      }
    }
    return { id, sequence, occurredAt, visibleAt, changeType, entries };
  });
  if (notes.size || checkpoints.size) throw new Error(invalid);
  return events;
}
