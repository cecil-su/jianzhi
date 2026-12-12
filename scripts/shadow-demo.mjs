// Optional, offline example of a host calling the CLI. Uses only synthetic
// data in its own temporary home, even if JIANZHI_HOME is already set.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const sandbox = mkdtempDisposableSync(join(tmpdir(), "jianzhi-demo-"));
function call(args, message) {
  const result = execFileSync(process.execPath, [cli, "--home", sandbox.path, "--json", ...args], {
    input: message && JSON.stringify(message), encoding: "utf8", timeout: 10000,
  });
  return JSON.parse(result);
}

try {
  call(["init"]);
  call(["remember", "周末自己做饭", "--ref", "home"]);
  call(["mind", "confirm", "diet", "周末自己做饭", "--ref", "home", "--sequence", "1", "--expected", "0"]);
  call(["remember", "周末项目订餐", "--ref", "team"]);

  // The active user input comes from the trusted host before extensions run.
  const userText = "周末";
  const userHash = createHash("sha256").update(userText).digest("hex");
  const scope = ["--scope", "main"];
  const envelope = {
    version: 1, agent: "demo", session: "s1", branch: "active", turn: "t1",
    parts: [{ kind: "user", text: userText }, { kind: "injected", text: "扩展提供的内容" }],
  };
  const receipt = call(["shadow", "predict", "meal", ...scope, "--split", "regression",
    "--agent", "demo", "--session", "s1", "--branch", "active", "--turn", "t1",
    "--allow", "local.shadow", "--user-hash", userHash], envelope);
  console.log("预测回执", receipt);

  // A separate, later observation. The host's original answer is unaffected.
  const result = call(["shadow", "score", "meal", ...scope, "--seal", receipt.seal,
    "--outcome", "evidence", "--ref", "home", "--sequence", "1"]);
  console.log("事后核对", {
    "应引用": result.outcome.ref, "字面检索": result.baseline?.evidence.ref,
    "确认项": result.candidate?.evidence.ref,
  });
  console.log("分组统计", call(["shadow", "report", ...scope, "--split", "regression"]));
} finally {
  sandbox.remove();
}
