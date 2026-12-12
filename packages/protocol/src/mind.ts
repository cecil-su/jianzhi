import type { Position, ReadView, Route } from "./index.js";

export type Citation = Route & {
  instance: string;
  ref: string;
  sequence: number;
  eventKey: string;
};

export type Candidate = {
  domain: "personal" | "business" | "agent";
  kind: "observation" | "inference";
  text: string;
  evidence: Citation;
  basedOn?: { id: string; version: number } | undefined;
  interval?: { from: string; until: string } | undefined;
};

export type Checked = Candidate & {
  speaker: "unverified" | "external";
  author: "record" | "ai";
};

export type Feedback = {
  text: string;
  ref: string;
  sequence: number;
  interval?: Candidate["interval"];
};

export type Review = Revision & {
  state: "superseded" | "review" | "outside" | "confirmed" | "candidate";
  quote: string;
};

export type Extraction = {
  evidence: Citation;
  domain: Candidate["domain"];
  id: string;
  expected: number;
  model: string;
};

// Supplied by a trusted host, never deserialized from the model or its output.
export interface ExtractionPolicy {
  signal: AbortSignal;
  permits(request: Extraction): boolean;
}

export interface Extractor {
  model: string;
  propose(quote: string): Promise<unknown>;
}

export interface Mind {
  extract(home: string, route: Route, request: Extraction, provider: Extractor, policy: ExtractionPolicy): Promise<Revision | null>;
  personal(home: string, route: Route, at?: string): Review[];
  confirm(home: string, scope: string, id: string, expected: number, feedback: Feedback): Revision;
  review(home: string, route: Route, at?: string): Review[];
  save(home: string, route: Route, id: string, expected: number, input: unknown): Revision;
  restore(home: string, route: Route, id: string, expected: number, version: number): Revision;
  history(home: string, route: Route, at?: string): Revision[];
  check(home: string, route: Route, candidate: unknown, at?: string): Checked;
}

export type Revision = Checked & {
  id: string;
  version: number;
  savedAt: string;
  model?: string;
  confirmed?: true;
  restoredFrom?: number;
};

export type Journal = RevisionLog<Revision>;

export interface RevisionLog<T> extends ReadView {
  position: Position;
  now: string;
  history: T[]; // chronological, scoped to one stream
  append(revision: T): void;
}
