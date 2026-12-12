import type { Citation } from "./index.js";

export type FocusSpec =
  | { kind: "commitment"; owner: string; condition?: string | undefined; closeWhen: string }
  | { kind: "question" | "opportunity" | "prediction" };

export type Pointer = { ref: string; sequence: number };
export type FocusChange =
  | { action: "add"; spec: FocusSpec; origin: Pointer }
  | { action: "pause" | "resume" | "dismiss" };

export type FocusRevision = {
  id: string;
  version: number;
  savedAt: string;
  action: FocusChange["action"];
  spec: FocusSpec;
  origin: Citation;
  paused: boolean;
  dismissed: boolean;
};

export type FocusItem = FocusRevision & {
  title: string;
  state: "observing" | "candidate" | "dormant" | "dismissed" | "review";
};

export interface Focus {
  change(home: string, scope: string, id: string, expected: number, change: FocusChange): FocusItem;
  show(home: string, scope: string, id?: string): FocusItem[];
}
