import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
let range = "--all";
if (!process.argv.includes("--full")) {
  try {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    const base = event.pull_request?.base?.sha ?? event.before;
    if (/^[a-f0-9]{40}$/.test(base ?? "") && !/^0+$/.test(base)) {
      execFileSync("git", ["cat-file", "-e", base]);
      const start = event.pull_request
        ? execFileSync("git", ["merge-base", base, "HEAD"], { encoding: "utf8" }).trim()
        : base;
      range = `${start}..HEAD`;
    }
  } catch {
    /* Full scan is the fail-closed fallback. */
  }
}
execFileSync(
  join(process.env.RUNNER_TEMP ?? "/tmp", "gitleaks"),
  [
    "git",
    "--redact=100",
    "--no-banner",
    "--verbose",
    `--config=${join(process.cwd(), ".gitleaks.toml")}`,
    `--log-opts=${range}`,
  ],
  { stdio: "inherit" },
);
