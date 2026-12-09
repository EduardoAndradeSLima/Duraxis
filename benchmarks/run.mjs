import { cpus, totalmem, platform, release, arch } from "node:os";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
process.chdir(root);
const suites = {
  optimizer: ["benchmarks/optimizer.mjs"],
  aggregates: ["--expose-gc", "benchmarks/aggregates.mjs"],
  validation: ["benchmarks/document-validation.mjs"],
  paths: ["--expose-gc", "benchmarks/document-paths.mjs"],
  mutations: ["benchmarks/mutations.mjs"],
  joins: ["--expose-gc", "benchmarks/joins.mjs"],
  concurrency: ["scripts/stress/concurrency-baseline.mjs", "50", "4", "optimistic"],
};
const selected = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(suites);
if (selected.some((suite) => !Object.hasOwn(suites, suite)))
  throw new Error(`Choose suites: ${Object.keys(suites).join(", ")}`);
const repetitions = Number(process.env.BENCH_RUN_REPETITIONS ?? 1);
if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 100)
  throw new Error("BENCH_RUN_REPETITIONS must be an integer from 1 to 100");
const git = (...args) => {
  const result = spawnSync("git", args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
};
const packageVersions = Object.fromEntries(
  readdirSync("packages", { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => JSON.parse(readFileSync(`packages/${entry.name}/package.json`, "utf8")))
    .map(({ name, version }) => [name, version]),
);
const configKeys = [
  "BENCH_ITERATIONS",
  "BENCH_REPEATS",
  "BENCH_SIZES",
  "BENCH_SIZE",
  "BENCH_DRIVER",
  "BENCH_DOCUMENT_BYTES",
  "BENCH_FANOUT",
  "BENCH_TAG_FANOUT",
  "BENCH_BATCHES",
  "BENCH_WORKLOAD",
  "BENCH_LABEL",
  "BENCH_CORE_PATH",
  "BENCH_OPTIMIZER",
  "BASELINE_CORE_PATH",
];
const configuration = Object.fromEntries(
  configKeys.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]),
);
const gitStatus = git("status", "--porcelain");
const report = {
  schemaVersion: 1,
  startedAt: new Date().toISOString(),
  commit: git("rev-parse", "HEAD"),
  workingTreeDirty: gitStatus === null ? null : gitStatus !== "",
  runtime: process.version,
  platform: {
    os: platform(),
    release: release(),
    arch: arch(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    totalMemoryBytes: totalmem(),
  },
  packageVersions,
  configuration,
  repetitions,
  runs: [],
};
const outputDirectory = resolve(process.env.BENCH_OUTPUT_DIR ?? "benchmarks/runs");
mkdirSync(outputDirectory, { recursive: true });
const stamp = new Date().toISOString().toLowerCase().replace(/[:.]/g, "-");
const filename = `${stamp}-${process.pid}`;
let failed = false;
for (const suite of selected) {
  for (let repetition = 1; repetition <= repetitions; repetition++) {
    console.error(`Running ${suite} (${repetition}/${repetitions})`);
    const start = performance.now();
    const result = spawnSync(process.execPath, suites[suite], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: process.env,
    });
    const run = {
      suite,
      repetition,
      command: [process.execPath, ...suites[suite]],
      elapsedMs: performance.now() - start,
      exitCode: result.status,
      signal: result.signal,
      error: result.error?.message,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
    report.runs.push(run);
    if (result.status !== 0) failed = true;
    // Persist each completed run, including failures, so interruption cannot erase earlier evidence.
    writeFileSync(
      resolve(outputDirectory, `${filename}.json`),
      JSON.stringify(report, null, 2) + "\n",
    );
  }
}
report.finishedAt = new Date().toISOString();
writeFileSync(resolve(outputDirectory, `${filename}.json`), JSON.stringify(report, null, 2) + "\n");
const lines = [
  "# Benchmark run",
  "",
  `- Commit: ${report.commit ?? "unavailable"}`,
  `- Working tree dirty: ${report.workingTreeDirty}`,
  `- Runtime: ${report.runtime}`,
  `- Host: ${report.platform.os} ${report.platform.release} ${report.platform.arch}; ${report.platform.cpu}`,
  `- Configuration: ${JSON.stringify(configuration)}`,
  "",
  "| Suite | Repetition | Exit code | Process elapsed (ms) |",
  "| --- | ---: | ---: | ---: |",
  ...report.runs.map(
    (run) =>
      `| ${run.suite} | ${run.repetition} | ${run.exitCode ?? "signal/error"} | ${run.elapsedMs.toFixed(1)} |`,
  ),
  "",
  "See the adjacent JSON for raw workload metrics and errors. Process elapsed includes setup and is not a throughput measurement.",
  "",
];
writeFileSync(resolve(outputDirectory, `${filename}.md`), lines.join("\n"));
console.error(`Results: ${resolve(outputDirectory, filename)}.{json,md}`);
if (failed) process.exitCode = 1;
