import type { ReadView, Route } from "./index.js";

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

export interface Mind {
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
  confirmed?: true;
  restoredFrom?: number;
};

export interface Journal extends ReadView {
  now: string;
  history: Revision[]; // chronological, scoped to one stream
  append(revision: Revision): void;
}
