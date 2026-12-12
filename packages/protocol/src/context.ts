import type { Citation } from "./mind.js";

export type TurnBinding = {
  agent: string;
  session: string;
  branch: string;
  turn: string;
  userHash: string;
};

export type ContextGrant = TurnBinding & {
  scope: string;
  allow: "local.context";
  term?: string | undefined;
  bytes: number;
  strategy?: "direct" | "related" | undefined;
};

export type EvidenceRecord = {
  evidence: Citation;
  occurredAt: string;
  via: "match" | "revision" | "linked" | "correction";
  text: string;
  related: string[];
  confirmations: { id: string; version: number; interval?: { from: string; until: string } }[];
};

export type EvidencePacket = { version: 1; question: string; records: EvidenceRecord[] };

export type ContextResult = { ignored: true } |
  { status: "empty" | "limited"; bytes: 0; packet: null } |
  { status: "ready"; bytes: number; packet: EvidencePacket };

// An evaluation grant cannot be inferred from permission to look up context.
export type AssessmentGrant = Omit<ContextGrant, "allow"> & {
  allow: "local.assess";
  model: string;
  timeoutMs: number;
};

export interface Assessor {
  model: string;
  assess(input: EvidencePacket, signal: AbortSignal): Promise<unknown>;
}

export interface AssessmentPolicy {
  signal: AbortSignal;
  permits(request: AssessmentGrant): boolean;
}

export type Assessment = { ignored: true } |
  { status: "empty" | "limited"; calls: 0; bytes: 0 } |
  { status: "supported" | "conflict" | "insufficient"; calls: 1; bytes: number;
    quotes: { evidence: Citation; quote: string }[] };
