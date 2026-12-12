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
  interval?: { from: string; until: string } | undefined;
};

export type Checked = Candidate & {
  speaker: "unverified" | "external";
  author: "record" | "ai";
};

export interface Mind {
  save(home: string, route: Route, id: string, expected: number, input: unknown): Revision;
  restore(home: string, route: Route, id: string, expected: number, version: number): Revision;
  history(home: string, route: Route, at?: string): Revision[];
  check(home: string, route: Route, candidate: unknown, at?: string): Checked;
}

export type Revision = Checked & {
  id: string;
  version: number;
  savedAt: string;
  restoredFrom?: number;
};

export interface Journal extends ReadView {
  now: string;
  history: Revision[]; // chronological, scoped to one stream
  append(revision: Revision): void;
}
