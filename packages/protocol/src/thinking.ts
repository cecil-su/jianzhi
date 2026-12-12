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
  delta?: {
    previousId: string;
    added: number[];
    revised: number[];
    removed: number;
    reused: boolean;
    findingChanged?: boolean;
    newCounter?: boolean;
  };
  communication: "silent" | "review";
};

export interface ResearchView extends ReadView {
  now: string;
  position: Position;
  // A removed focus can still rule out automatic discovery. Neither
  // exclusion needs to expose the retired content to consumers.
  retiredOrigin?(ref: string): boolean;
  attempted?(fingerprint: string): boolean;
  focuses: FocusRevision[];
  runs: ThinkRun[];
  append(run: ThinkRun): void;
}

export type ThinkReport = {
  run: ThinkRun;
  question: string;
  records: string[];
  outdated: boolean;
  previousFinding?: string;
};

export interface Thinking {
  history(home: string, scope: string, id?: string): ThinkReport[];
  offline(home: string, request: ThinkRequest, policy: ThinkPolicy): Promise<ThinkRun | null>;
  run(home: string, request: ThinkRequest, provider: Investigator, policy: ThinkPolicy): Promise<ThinkRun | null>;
}
