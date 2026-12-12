#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { runCli } from "@jianzhi/cli";
import { startApplication } from "./app.js";

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const runtime = await startApplication();
try {
  process.exitCode = await runCli(runtime, version, process.argv.slice(2));
} finally {
  await runtime.dispose();
}
