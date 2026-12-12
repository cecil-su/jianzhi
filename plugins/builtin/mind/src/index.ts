import { extraction } from "./extract.js";
import { historyService } from "./history.js";
import { defineComponent } from "@jianzhi/kernel";
import type { Mind } from "@jianzhi/protocol";
import { checkParent } from "./review.js";
import { check, cutoff } from "./evidence.js";

export const mind = defineComponent({
  name: "mind",
  inject: ["storage"],
  apply(ctx) {
    const storage = ctx.storage;
    const lifetime = new AbortController();
    ctx.effect(() => () => lifetime.abort());
    const service: Mind = {
      ...historyService(storage),
      extract: extraction(storage, lifetime.signal),
      personal(home, route, at) {
        return service.review(home, route, at)
          .filter(r => r.domain === "personal" && r.state === "confirmed");
      },
      check(home, route, input, at) {
        const time = cutoff(at);
        if (storage.journal) {
          return storage.journal(home, route, "read", view => {
            const result = check(view, route, input, time);
            checkParent(view, "", result, time);
            return result;
          });
        }
        return storage.read(home, route, time, view => {
          const result = check(view, route, input, time);
          if (result.basedOn) throw new Error("当前存储不支持认知历史。");
          return result;
        });
      },
    };
    ctx.provide("mind", service);
  },
});
