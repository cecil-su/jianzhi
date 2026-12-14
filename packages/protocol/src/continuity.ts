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

export interface Continuity {
  resume(home: string, route: Route, bytes?: number): ResumeResult;
  contribute(home: string, route: Route, input: unknown): Handoff;
}
