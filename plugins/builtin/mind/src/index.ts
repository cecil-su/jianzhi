import { historyService } from "./history.js";
import { defineComponent } from "@jianzhi/kernel";
import type { Mind } from "@jianzhi/protocol";
import { check, cutoff } from "./evidence.js";

export const mind = defineComponent({
  name: "mind",
  inject: ["storage"],
  apply(ctx) {
    const storage = ctx.storage;
    const service: Mind = {
      ...historyService(storage),
      check(home, route, input, at) {
        const time = cutoff(at);
        return storage.read(home, route, time, view => check(view, route, input, time));
      },
    };
    ctx.provide("mind", service);
  },
});
