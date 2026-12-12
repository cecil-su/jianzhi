import { createHash } from "node:crypto";
import { normalize, type FocusNotice, type FocusRevision } from "@jianzhi/protocol";
import { cite, head, project, type View } from "./evidence.js";

// Never fall back to a previous revision of a revoked item.
export function latest(view: View) {
  const items = new Map(view.history.map(r => [r.id, r]));
  return [...items.values()].filter(r => r.action !== "revoke");
}

function fingerprint(text: string) {
  return createHash("sha256").update(normalize(text).trim().replace(/\s+/gu, " ")).digest("hex");
}

function notice(view: View, r: FocusRevision): FocusNotice | null {
  if (r.muted || r.dismissed || r.spec.kind === "prediction" || (r.paused && r.spec.kind !== "commitment")) {
    return null;
  }
  const item = project(view, r);
  if (item.next === "none") return null;
  const announced = new Set(r.announced);
  // A manually reviewed checkpoint may have bypassed the inbox.
  for (const quote of [item.title, item.quotes.progress, item.quotes.activation]) {
    if (quote) announced.add("link:" + fingerprint(quote));
  }
  const changes: FocusNotice["changes"] = [];
  const seen = new Set<string>();
  function include(ref: string, reason: string) {
    const row = head(view, ref);
    if (!row || seen.has(ref)) return;
    seen.add(ref);
    const quote = view.body(row.id);
    const key = reason + ":" + fingerprint(quote);
    if (announced.has(key)) return;
    announced.add(key);
    changes.push({ evidence: cite(view, r.origin, row), quote });
  }
  // A revision to verified evidence matters even if its text repeats.
  for (const role of item.stale) {
    const old = item[role];
    if (old) include(old.ref, role + ":" + old.eventKey);
  }
  for (const c of item.pending) include(c.ref, "link");
  if (!changes.length) return null;
  const version = r.version + 1;
  view.append({ ...r, action: "inbox", savedAt: view.now, version, announced: [...announced] });
  return { id: r.id, version, next: item.next, changes };
}

// A pull records presentation, not acceptance, success, or permission.
export function collect(view: View) {
  const notices: FocusNotice[] = [];
  for (const r of latest(view)) {
    const entry = notice(view, r);
    if (entry) notices.push(entry);
  }
  return notices;
}
