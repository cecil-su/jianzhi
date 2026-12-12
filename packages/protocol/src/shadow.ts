import type { Citation, Revision, RevisionLog } from "./index.js";

export type Split = "regression" | "independent";
export type ShadowChoice = {
  evidence: Citation;
  bytes: number;
  mindId?: string;
  mindVersion?: number;
};

export type ShadowOutcome = Citation | "silent" | "unknown";

export type ShadowRevision = {
  id: string;
  version: 1 | 2;
  savedAt: string;
  split: Split;
  nonce: string;
  queryHash: string;
  turnHash: string;
  cutoff: number;
  algorithm: "literal-confirmed-v1";
  dependencies: { ref: string; mindId?: string }[];
  baseline: ShadowChoice | null;
  candidate: ShadowChoice | null;
  seal: string;
  outcome?: ShadowOutcome;
};

export interface ShadowView extends RevisionLog<ShadowRevision> {
  mind: Revision[];
  excluded(key: "id" | "query" | "turn", value: string): boolean;
  retire(id: string): void;
}

// Supplied independently by the host, never by an agent message or a note.
export type ShadowGrant = {
  id: string;
  scope: string;
  split: Split;
  allow: "local.shadow";
  agent: string;
  session: string;
  branch: string;
  turn: string;
  userHash: string;
};

export type ShadowReceipt = { ignored: true } | { id: string; split: Split; seal: string; savedAt: string };

export type ShadowGrade = {
  id: string;
  scope: string;
  seal: string;
  outcome: "silent" | "unknown" | { ref: string; sequence: number };
};

export type ShadowMetric = {
  hit: number;
  missed: number;
  wrong: number;
  unnecessary: number;
  correctSilence: number;
  bytes: number;
};

export type ShadowReport = {
  split: Split;
  pending: number;
  unknown: number;
  evaluated: number;
  baseline: ShadowMetric;
  candidate: ShadowMetric;
};

export type ShadowResult = {
  id: string;
  split: Split;
  seal: string;
  predictedAt: string;
  scoredAt: string;
  outcome: ShadowOutcome;
  baseline: ShadowChoice | null;
  candidate: ShadowChoice | null;
};

export interface Shadow {
  predict(home: string, grant: ShadowGrant, envelope: unknown): ShadowReceipt;
  show(home: string, scope: string, id: string): ShadowResult | Exclude<ShadowReceipt, { ignored: true }>;
  score(home: string, grade: ShadowGrade): ShadowResult;
  report(home: string, scope: string, split: Split): ShadowReport;
  forget(home: string, scope: string, id: string): void;
}
