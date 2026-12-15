import type { Privacy } from "./privacy.js";
export type { Privacy, PrivacyCounts, PrivacyState } from "./privacy.js";
import type { ContinuityView } from "./continuity.js";
import { z } from "zod";

export type { Episode, EpisodeLedger, EpisodePlan, EpisodePoint, EpisodeRevision, Episodes, EpisodeView, Evidence } from "./episodes.js";
export type { Continuity, Contribution, ContinuityView, Handoff, HistoryOptions, HistoryPage, ResumePacket, ResumeResult, ReviewPage } from "./continuity.js";

export { type Capability, capabilitySchema, type Manifest, manifestSchema, pluginId } from "./plugin.js";

export const name = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}._:/-]{0,159}$/u);
export const sensitive = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:Bearer\s+[\w.-]{8,}|gh[pousr]_[\w]{20,}|sk-[\w-]{16,})|(?:密码|password|api[_-]?key|access[_-]?token|cookie|authorization)\s*["']?\s*[:=]\s*\S/i;
// Only trusted in-process callers bind a generation across asynchronous work.
// This is a stale-work guard, never an authorization or a wire field.
export type Route = { source: string; scope: string; expectedAccess?: string };

export function destination(source = "local", scope = "main"): Route {
  if (!name.safeParse(source).success || !name.safeParse(scope).success ||
      sensitive.test(source) || sensitive.test(scope)) throw new Error("请检查来源和范围标识。");
  return { source, scope };
}

export function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase();
}

export type Health = {
  home: string;
  schemaVersion: number;
  initializedAt: string;
  model: { provider: string; id: string } | null;
};

export type Entry = { ref: string; kind: string; body: string; related: string[] };
export type Experience = {
  key: string;
  occurredAt: string;
  availableAt?: string | undefined;
  entries: Entry[];
};
export type Position = { instance: string; revision: number; sequence: number; digest: string };
export function samePosition(a: Position | null, b: Position | null) {
  return a?.instance === b?.instance && a?.revision === b?.revision &&
    a?.sequence === b?.sequence && a?.digest === b?.digest;
}

export type Batch = Omit<Position, "sequence"> & { events: Experience[] };
export type Receipt = Route & { revision: number; sequence: number; addedEvents: number; addedRecords: number };
export type RecordInfo = Omit<Entry, "body"> & {
  id: number;
  sequence: number;
  eventKey: string;
  occurredAt: string;
  visibleAt: string;
  learnedAt: string;
};

// Both callbacks are synchronous. The handles are valid only inside the
// transaction; no file handles or engine-specific query syntax cross this API.
export interface WriteView {
  current: Position | null;
  has(ref: string): boolean;
}
export interface ReadView {
  rows: RecordInfo[]; // newest visible records first
  body(id: number): string;
  candidates(needle: string): ReadonlySet<number> | null; // null means scan all
}

export interface Storage {
  privacy?: Privacy;
  continuity?<T>(home: string, route: Route, mode: "read" | "write", select: (view: ContinuityView) => T): T;
  initialize(home: string): Health & { created: boolean };
  status(home: string, options?: { check?: boolean }): Health;
  cursor(home: string, route: Route): Position | null;
  append(home: string, route: Route, plan: (view: WriteView) => Batch): Receipt;
  read<T>(home: string, route: Route, asOf: string | null, select: (view: ReadView) => T): T;
}

export interface Memory {
  cursor(home: string, route: Route): Position | null;
  /** Append one live event. Snapshot imports use separate streams. */
  capture(home: string, route: Route, instance: string, event: Experience): Receipt;
  ingest(home: string, route: Route, input: unknown, expected?: Position | null): Receipt;
  remember(home: string, scope: string, body: string, ref?: string, links?: string[]): Receipt & { ref: string };
}

export type Reason = "match" | "revision" | "linked";
export type RecallResult = Route & {
  asOf: string | null;
  truncated: boolean;
  records: Array<Omit<RecordInfo, "id"> & { reason: Reason; body: string; replacedBySequence: number | null }>;
};

export interface Retrieval {
  recall(home: string, route: Route, query: string, at?: string, isRef?: boolean): RecallResult;
}
