import type { Position, ReadView, RecordInfo, Route } from "./index.js";

// A contribution is a claimed understanding, not new evidence or an authorization.
export type Contribution = {
  version: 1;
  basis: string;
  agent: string;
  session: string;
  summary: string;
};

export type Handoff = Omit<Contribution, "version" | "basis"> & {
  revision: number;
  through: number;
  eventKey: string;
  savedAt: string;
};

export interface ContinuityView extends Pick<ReadView, "rows" | "body"> {
  now: string;
  access?: string;
  position: Position;
  headKey: string;
  previous: Handoff | null;
  episodes?: import("./episodes.js").EpisodeLedger;
  append(item: Handoff): void;
}

export type ResumePacket = Route & {
  version: 1;
  basis: string;
  instance: string;
  sequence: number;
  eventKey: string;
  state: "initial" | "unchanged" | "review" | "invalidated";
  previous: Handoff | null;
  records: Array<Omit<RecordInfo, "id"> & { body: string }>;
};

export type ResumeResult =
  | { status: "limited"; bytes: 0; packet: null }
  | { status: "ready"; bytes: number; packet: ResumePacket };

export type ReviewPage = Omit<ResumePacket, "basis" | "records" | "previous"> & {
  previous?: Handoff | null; // First page only.
  records: Array<ResumePacket["records"][number] & { part: number; parts: number }>;
} & (
  | { status: "more"; next: string }
  | { status: "complete"; next: null; basis: string }
);

export type HistoryOptions = {
  order?: "older" | "newer";
  start?: string;
  head?: number;
  kind?: string;
  query?: string;
  limit?: number;
  chars?: number;
  offset?: number;
};

export type HistoryPage = {
  status: "ready" | "empty" | "invalidated";
  head: number;
  next: string | null;
  records: Array<Pick<RecordInfo, "ref" | "sequence" | "kind" | "occurredAt"> & {
    text: string;
    nextOffset: number | null;
  }>;
};

export interface Continuity {
  history(home: string, route: Route, options?: HistoryOptions): HistoryPage;
  resume(home: string, route: Route, bytes?: number): ResumeResult;
  review(home: string, route: Route, after?: string): ReviewPage;
  contribute(home: string, route: Route, input: unknown): Handoff;
}
