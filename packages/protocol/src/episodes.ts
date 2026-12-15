import type { Route } from "./index.js";

// References are local to the bound source, scope and instance. Even a
// literal decision is a citation, never proof of identity or authorization.
export type Evidence = { ref: string; sequence: number };
export type EpisodePoint = {
  kind: "statement" | "decision" | "finding" | "inference" | "open";
  text: string;
  evidence: Evidence[];
};
export type Episode = {
  id: string;
  title: string;
  points: EpisodePoint[];
  updated: number;
};
export type EpisodeRevision = {
  revision: number;
  through: number;
  savedAt: string;
  agent: string;
  entries: Episode[];
  retired: Array<{ id: string; evidence: Evidence[] }>;
};

export interface EpisodeLedger {
  read(revision?: number): EpisodeRevision | null;
  append(item: EpisodeRevision): void;
}

export type EpisodeView = Route & {
  instance: string;
  revision: number;
  through: number;
  head: number;
  invalidated: number;
  sources: Array<Evidence & { kind: string }>;
  entries: Episode[];
  historical: boolean;
  agent: string | null;
  savedAt: string | null;
  retired: EpisodeRevision["retired"];
};
export type EpisodePlan = EpisodeView & {
  basis: string;
  until: number;
  records: Array<Evidence & { kind: string; body: string; occurredAt: string; related: string[] }>;
};
export interface Episodes {
  current(home: string, route: Route, revision?: number): EpisodeView;
  plan(home: string, route: Route): EpisodePlan;
  apply(home: string, route: Route, basis: string, agent: string, changes: unknown): {
    revision: number; through: number; remaining: number; updated: number; retired: number;
  };
}
