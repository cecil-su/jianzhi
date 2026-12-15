import type { DatabaseSync } from "node:sqlite";
import type { ContinuityView, ReadView, Route } from "@jianzhi/protocol";
import { z } from "zod";
import { episodeLedger } from "./episodes.js";
import { withMemory } from "./database.js";
import { authorize, continuityVersion, migrate } from "./policy.js";

const head = z.object({
  id: z.int().positive(), instance: z.string(), revision: z.int().positive(),
  sequence: z.int().positive(), digest: z.string(), eventKey: z.string(),
  visible: z.string(), learned: z.string(),
});
const handoff = z.strictObject({
  revision: z.int().positive(), through: z.int().positive(), eventKey: z.string(),
  agent: z.string(), session: z.string(), summary: z.string(), savedAt: z.string(),
});

export function continuityLog<T>(home: string, route: Route, mode: "read" | "write",
    select: (view: ContinuityView) => T,
    readView: (db: DatabaseSync, id: number, at: null) => ReadView) {
  return withMemory(home, mode === "write", db => {
    const access = authorize(db, route);
    const now = new Date().toISOString();
    const stream = head.safeParse(db.prepare(`SELECT s.id,s.instance,s.revision,s.sequence,s.digest,
      e.event_key AS eventKey,e.visible_at AS visible,e.learned_at AS learned
      FROM streams s JOIN events e ON e.stream_id=s.id AND e.sequence=s.sequence
      WHERE s.source=? AND s.scope=?`).get(route.source, route.scope));
    if (!stream.success) throw new Error("该来源和范围没有可接续的经历。");
    const { id, eventKey, visible, learned, ...position } = stream.data;
    if (visible > now || learned > now) throw new Error("最新经历尚不可见，请检查时间。");

    const upgraded = Number(db.prepare("PRAGMA user_version").get()?.user_version) >= continuityVersion;
    const last = upgraded ? db.prepare(`SELECT revision,through,event_key AS eventKey,
      agent,session,summary,saved_at AS savedAt FROM handoffs
      WHERE stream_id=? ORDER BY revision DESC LIMIT 1`).get(id) : undefined;
    const previous = last ? handoff.parse(last) : null;
    if (previous && (previous.savedAt > now || previous.through > position.sequence ||
        db.prepare("SELECT event_key FROM events WHERE stream_id=? AND sequence=?")
          .get(id, previous.through)?.event_key !== previous.eventKey)) {
      throw new Error("交接位置与经历不一致，请先核对来源与时间。");
    }
    const { rows, body } = readView(db, id, null);
    return select({
      ...(access === "initial" ? {} : { access }), now, rows, body, position, headKey: eventKey, previous,
      episodes: episodeLedger(db, id, mode, position.sequence),
      append(item) {
        if (mode !== "write" || item.revision !== (previous?.revision ?? 0) + 1 ||
            item.eventKey !== eventKey || item.through !== position.sequence) {
          throw new Error("交接位置无效。");
        }
        if (!upgraded) migrate(db);
        db.prepare(`INSERT INTO handoffs
          (stream_id,revision,through,event_key,agent,session,summary,saved_at)
          VALUES (?,?,?,?,?,?,?,?)`).run(id, item.revision, item.through, item.eventKey,
          item.agent, item.session, item.summary, now);
      },
    });
  });
}
