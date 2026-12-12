import type { Assessment, AssessmentGrant, AssessmentPolicy, Assessor, ContextGrant, ContextResult } from "./context.js";
import type { ShadowView } from "./shadow.js";
import type { ResearchView } from "./thinking.js";
import type { FocusRevision } from "./focus.js";
import type { Journal, RevisionLog } from "./mind.js";
import { z } from "zod";

export { type Capability, capabilitySchema, type Manifest, manifestSchema, pluginId } from "./plugin.js";

export const name = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}._:/-]{0,159}$/u);
export const sensitive = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:Bearer\s+[\w.-]{8,}|gh[pousr]_[\w]{20,}|sk-[\w-]{16,})|(?:密码|password|api[_-]?key|access[_-]?token|cookie|authorization)\s*["']?\s*[:=]\s*\S/i;
export type Route = { source: string; scope: string };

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
  instance: string;
  rows: RecordInfo[]; // newest visible records first
  body(id: number): string;
  candidates(needle: string): ReadonlySet<number> | null; // null means scan all
}

export interface Storage {
  readonly privacy?: Privacy;
  shadow?<T>(home: string, route: Route, mode: "read" | "write", action: (view: ShadowView) => T): T;
  research?<T>(home: string, route: Route, mode: "read" | "write", action: (view: ResearchView) => T): T;
  focusLog?<T>(home: string, route: Route, mode: "read" | "write", action: (view: RevisionLog<FocusRevision>) => T): T;
  // "current" is read-only and must reject a stream head hidden by clock rollback.
  journal?<T>(home: string, route: Route, mode: "read" | "write" | "current", action: (view: Journal) => T): T;
  initialize(home: string): Health & { created: boolean };
  status(home: string, options?: { check?: boolean }): Health;
  cursor(home: string, route: Route): Position | null;
  append(home: string, route: Route, plan: (view: WriteView) => Batch): Receipt;
  read<T>(home: string, route: Route, asOf: string | null, select: (view: ReadView) => T): T;
}

export interface Memory {
  cursor(home: string, route: Route): Position | null;
  ingest(home: string, route: Route, input: unknown, expected?: Position | null): Receipt;
  remember(home: string, scope: string, body: string, ref?: string, links?: string[]): Receipt & { ref: string };
}

export type Reason = "match" | "revision" | "linked";
export type RecallResult = Route & {
  asOf: string | null;
  truncated: boolean;
  records: Array<Omit<RecordInfo, "id"> & { reason: Reason; body: string; replacedBySequence: number | null }>;
};

export type { Assessment, AssessmentGrant, AssessmentPolicy, Assessor, ContextGrant, ContextResult,
  EvidencePacket, EvidenceRecord, TurnBinding } from "./context.js";

export interface Retrieval {
  context(home: string, grant: ContextGrant, envelope: unknown): ContextResult;
  assess(home: string, grant: AssessmentGrant, envelope: unknown,
    provider: Assessor, policy: AssessmentPolicy): Promise<Assessment>;
  recall(home: string, route: Route, query: string, at?: string, isRef?: boolean): RecallResult;
}

export type { Citation, Candidate, Checked, Extraction, ExtractionPolicy, Extractor, Feedback, Journal, Mind, Review, Revision, RevisionLog } from "./mind.js";

export type { Focus, FocusChange, FocusItem, FocusNotice, FocusRevision, FocusSpec, Pointer } from "./focus.js";

export type { Investigation, Investigator, Proposal, ResearchView, Thinking, ThinkPolicy, ThinkReport, ThinkRequest, ThinkRun } from "./thinking.js";

export type PrivacyCounts = { records: number; mind: number; focus: number; thinking: number; shadow?: number };

// The storage owner enforces exclusions for every access to the stream.
// Snapshots contain no configuration, executable programs or plugin grants.
export interface Privacy {
  revoke(home: string, route: Route): { revoked: true };
  forget(home: string, route: Route, ref: string, sequence: number): PrivacyCounts;
  purge(home: string, route: Route): PrivacyCounts;
  backup(home: string, file: string): { digest: string };
  restore(home: string, file: string, target: string): { restored: true; isolatedFocuses: number };
}

export type { Shadow, ShadowChoice, ShadowGrade, ShadowGrant, ShadowMetric, ShadowOutcome, ShadowReceipt,
  ShadowReport, ShadowResult, ShadowRevision, ShadowView, Split } from "./shadow.js";
