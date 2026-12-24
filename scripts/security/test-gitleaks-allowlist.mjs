import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const scanner = process.argv[2];
if (!scanner)
  throw new Error("Usage: node scripts/security/test-gitleaks-allowlist.mjs /path/to/gitleaks");
const root = await mkdtemp(join(tmpdir(), "duraxis-gitleaks-allowlist-")),
  reportDirectory = await mkdtemp(join(tmpdir(), "duraxis-gitleaks-report-")),
  report = join(reportDirectory, "report.json"),
  allowedPath = "benchmarks/results/apse-maintenance-pilot-1k-wide-memory-warm-v4.json",
  unrelatedPath = "benchmarks/results/unrelated.json",
  fixtureCredential = randomBytes(32).toString("hex");

try {
  const fixtures = [
    [
      allowedPath,
      [
        "{",
        '  "metadata": {',
        `    "resumeKey": "${"a".repeat(64)}",`,
        `    "packages/core/src/indexes/index-key.ts": "${"b".repeat(64)}"`,
        "  },",
        `  "api_key": "${fixtureCredential}"`,
        "}",
      ].join("\n"),
    ],
    [unrelatedPath, `{"api_key":"${fixtureCredential}"}`],
  ];
  for (const [path, content] of fixtures) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }
  const scan = spawnSync(
    scanner,
    [
      "dir",
      "--redact=100",
      "--no-banner",
      `--config=${resolve(".gitleaks.toml")}`,
      "--report-format=json",
      `--report-path=${report}`,
      "--exit-code=0",
      root,
    ],
    { encoding: "utf8" },
  );
  if (scan.error) throw scan.error;
  assert.equal(scan.status, 0, "Gitleaks fixture scan should complete");
  const findings = JSON.parse(await readFile(report, "utf8"));
  assert.equal(
    findings.filter((finding) => finding.File.endsWith(allowedPath)).length,
    1,
    "The named benchmark exception must leave a credential-like field detectable in that artifact",
  );
  assert.equal(
    findings.filter((finding) => finding.File.endsWith(unrelatedPath)).length,
    1,
    "The exception must not suppress unrelated findings",
  );
  assert.ok(findings.every((finding) => finding.RuleID === "generic-api-key"));
  console.log(
    "PASS Gitleaks exceptions match only named benchmark metadata; credential-shaped and unrelated fixture findings remain detectable.",
  );
} finally {
  await rm(root, { recursive: true, force: true });
  await rm(reportDirectory, { recursive: true, force: true });
}
