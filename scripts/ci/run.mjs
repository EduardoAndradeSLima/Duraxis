import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const [command, ...args] = process.argv.slice(2);
const start = performance.now();
const result = spawnSync(command, args, { stdio: "inherit", shell: process.platform === "win32" });
if (process.env.GITHUB_STEP_SUMMARY) {
  let summary = `${[command, ...args].join(" ")}: exit ${result.status ?? result.signal}; ${((performance.now() - start) / 1000).toFixed(2)}s\n`;
  if (
    (args.includes("test:run") || args.includes("scripts/ci/windows-tests.mjs")) &&
    existsSync(".cache/vitest.json")
  ) {
    const r = JSON.parse(readFileSync(".cache/vitest.json", "utf8"));
    summary += `Tests: ${r.numPassedTests} passed, ${r.numFailedTests} failed, ${r.numPendingTests} skipped. External S3 integration remains opt-in.\n`;
  }
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
