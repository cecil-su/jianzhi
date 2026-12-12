import type { Citation } from "./index.js";

export type FocusSpec =
  | { kind: "commitment"; owner: string; condition?: string | undefined; closeWhen: string }
  | { kind: "question" | "opportunity" | "prediction" };

export type Pointer = { ref: string; sequence: number };
export type FocusChange =
  | { action: "add"; spec: FocusSpec; origin: Pointer }
  | { action: "activate" | "progress" | "resolve" | "rebind"; evidence: Pointer; quote: string }
  | { action: "pause" | "resume" | "dismiss" | "mute" | "unmute" | "archive" };

export type FocusRevision = {
  id: string;
  version: number;
  savedAt: string;
  action: FocusChange["action"] | "inbox" | "revoke";
  spec: FocusSpec;
  origin: Citation;
  activation?: Citation;
  progress?: Citation;
  resolution?: Citation;
  muted?: boolean;
  archived?: boolean;
  announced?: string[];
  paused: boolean;
  dismissed: boolean;
};

export type FocusItem = FocusRevision & {
  title: string;
  pending: Citation[];
  quotes: Partial<Record<"progress" | "activation" | "resolution", string>>;
  stale: ("origin" | "progress" | "activation" | "resolution")[];
  next: "verify-condition" | "verify-outcome" | "review" | "wait" | "none";
  state: "resolved" | "exploring" | "observing" | "candidate" | "dormant" | "dismissed" | "review";
};

export type FocusNotice = {
  id: string;
  version: number;
  next: FocusItem["next"];
  changes: { evidence: Citation; quote: string }[];
};

export interface Focus {
  revoke(home: string, scope: string, id: string, expected: number): { id: string; version: number; revoked: true };
  inbox(home: string, scope: string): FocusNotice[];
  change(home: string, scope: string, id: string, expected: number, change: FocusChange): FocusItem;
  show(home: string, scope: string, id?: string): FocusItem[];
}
