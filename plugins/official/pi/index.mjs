import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { serve } from "@jianzhi/sdk";
import { generate } from "./model.mjs";

await serve({ "model.generate": input => generate(input, ModelRuntime) });
