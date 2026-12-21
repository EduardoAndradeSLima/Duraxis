import { spawnSync } from "node:child_process";
import { windowsTestFiles } from "./windows-test-inventory.mjs";
console.log(
  `Windows compatibility: ${windowsTestFiles.length} platform-sensitive test files; full workspace runs in extended/prepublication validation.`,
);
if (process.argv.includes("--list")) {
  console.log(windowsTestFiles.join("\n"));
  process.exit(0);
}
const result = spawnSync(
  "pnpm",
  [
    "exec",
    "vitest",
    "run",
    "--maxWorkers=2",
    "--reporter=default",
    "--reporter=json",
    "--outputFile=.cache/vitest.json",
    ...windowsTestFiles,
  ],
  {
    stdio: "inherit",
    shell: process.platform === "win32",
  },
);
process.exitCode = result.status ?? 1;
