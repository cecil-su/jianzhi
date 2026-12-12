import type { Route } from "./index.js";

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
  check(home: string, route: Route, candidate: unknown, at?: string): Checked;
}
