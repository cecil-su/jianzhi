import type { Route } from "./index.js";

export type PrivacyState = "active" | "paused" | "revoked" | "purged";
export type PrivacyCounts = { records: number; handoffs: number; episodeRevisions?: number };
export interface Privacy {
  status(home: string, route: Route): { state: PrivacyState };
  bind(home: string, route: Route): Route;
  change(home: string, route: Route, action: "pause" | "unpause" | "revoke"): { state: PrivacyState };
  forget(home: string, route: Route, ref: string, sequence: number): PrivacyCounts;
  purge(home: string, route: Route, confirmation: string): PrivacyCounts;
  backup(home: string, file: string): { digest: string; omitted: number };
  restore(home: string, file: string, target: string): { restored: true; paused: number };
}
