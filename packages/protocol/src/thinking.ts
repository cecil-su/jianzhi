import type { Citation, FocusRevision, Position, ReadView } from "./index.js";

export type ThinkRequest = {
  id: string;
  scope: string;
  model: string;
  budget: { calls: 1; bytes: number; timeoutMs: number };
};

export type Investigation = {
  kind: "commitment" | "question" | "opportunity";
  question: string;
  records: string[];
  previous?: { finding: string; unknown: string; resumeWhen: string };
};

// Evidence indices address only the original texts in Investigation.records.
export type Proposal = {
  finding: string;
  supporting: number[];
  counter: number[];
  alternative: string;
  unknown: string;
  resumeWhen: string;
  useful: boolean;
};

export interface Investigator {
  model: string;
  investigate(input: Investigation, signal: AbortSignal): Promise<unknown>;
}

export interface ThinkPolicy {
  signal: AbortSignal;
  permits(request: ThinkRequest): boolean;
}

export type ThinkRun = ThinkRequest & {
  version: number;
  savedAt: string;
  status: "reserved" | "stopped" | "completed" | "abstained";
  reason?: "cancelled" | "timeout" | "conflict" | "failed" | "invalid" | "budget";
  focusId?: string;
  kind: Investigation["kind"];
  origin: Citation;
  evidence: Citation[];
  fingerprint: string;
  usage: { calls: number | null; inputBytes: number; outputBytes: number | null; elapsedMs: number };
  result?: Proposal;
  communication: "silent" | "review";
};

export interface ResearchView extends ReadView {
  now: string;
  position: Position;
  focuses: FocusRevision[];
  runs: ThinkRun[];
  append(run: ThinkRun): void;
}

export interface Thinking {
  offline(home: string, request: ThinkRequest, policy: ThinkPolicy): Promise<ThinkRun | null>;
  run(home: string, request: ThinkRequest, provider: Investigator, policy: ThinkPolicy): Promise<ThinkRun | null>;
}
