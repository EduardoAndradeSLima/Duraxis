const started = performance.now();
import { createHash } from "node:crypto";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
if (process.platform !== "linux" || process.arch !== "x64")
  throw Error("Scanner installer requires Linux x64");
const response = await fetch(
  "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz",
);
if (!response.ok) throw Error(`Scanner download failed: ${response.status}`);
const data = Buffer.from(await response.arrayBuffer());
if (
  createHash("sha256").update(data).digest("hex") !==
  "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb"
)
  throw Error("Scanner checksum mismatch");
const dir = mkdtempSync(join(tmpdir(), "duraxis-scanner-"));
try {
  const file = join(dir, "scanner.tgz");
  writeFileSync(file, data);
  execFileSync("tar", ["-xzf", file, "-C", process.env.RUNNER_TEMP ?? tmpdir(), "gitleaks"]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(
  `Verified Gitleaks 8.30.1 installation: ${((performance.now() - started) / 1000).toFixed(2)}s`,
);
