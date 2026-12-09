// Reuses the established suites and compiles historical Core sources in disposable directories.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, symlink, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { build } from "vite";
const root = resolve(import.meta.dirname, "..");
const directory = await mkdtemp(join(tmpdir(), "duraxis-stabilization-"));
const suites = (
  process.env.BENCH_SUITES ?? "optimizer,adaptive-materialization,optimizer-workloads"
).split(",");
const repeats = process.env.BENCH_REPEATS ?? "20";
const warmup = process.env.BENCH_WARMUP ?? "10";
const commits = (process.env.BENCH_COMMITS ?? "2208a92,ca04bb1,a59d69c,32befd8,working-tree").split(
  ",",
);
if (
  commits.some(
    (commit) => !["2208a92", "ca04bb1", "a59d69c", "32befd8", "working-tree"].includes(commit),
  )
)
  throw new Error("Unsupported stabilization baseline");
const report = {
  runtime: process.version,
  head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
  initialWorkingTreeDiffSha256: createHash("sha256")
    .update(execFileSync("git", ["diff"], { cwd: root, maxBuffer: 32 * 1024 * 1024 }))
    .digest("hex"),
  settings: {
    repeats,
    warmup,
    size: 80,
    adaptiveSizes: (process.env.BENCH_SIZES ?? "1024,102400,1048576").split(",").map(Number),
    initialWarmup: 30,
  },
  limitations:
    "Sequential local qualification, 20 samples by default; tail quantiles are descriptive. Official current storage drivers are shared by historical Core bundles. S3 uses the SDK fixture, not AWS. Process samples and resource high-water marks are not hard memory peaks. Pre-adaptive commits run only supported JSON optimizer configurations.",
  bundles: {},
  runs: [],
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
try {
  for (const commit of commits) {
    const target = commit === "working-tree" ? root : join(directory, commit);
    if (target !== root) {
      await mkdir(target, { recursive: true });
      const archive = execFileSync("git", ["archive", commit, "packages/core/src"], {
        cwd: root,
        maxBuffer: 32 * 1024 * 1024,
      });
      execFileSync("tar", ["-x", "-C", target], { input: archive });
      await writeFile(join(target, "package.json"), '{"type":"module"}');
      await symlink(
        join(root, "packages/core/node_modules"),
        join(target, "packages/core/node_modules"),
      );
      await symlink(join(root, "node_modules"), join(target, "node_modules"));
      for (const pkg of ["storage", "storage-memory", "storage-disk", "storage-s3"])
        await symlink(join(root, "packages", pkg), join(target, "packages", pkg));
      await build({
        configFile: false,
        logLevel: "silent",
        build: {
          target: "node24",
          minify: false,
          outDir: join(target, "packages/core/dist"),
          lib: {
            entry: join(target, "packages/core/src/index.ts"),
            formats: ["es"],
            fileName: () => "index.js",
          },
          rolldownOptions: { external: [/^node:/, /^@duraxis\//] },
        },
      });
      await mkdir(join(target, "benchmarks"), { recursive: true });
      for (const file of [
        "optimizer.mjs",
        "adaptive-materialization.mjs",
        "optimizer-workloads.mjs",
      ])
        await copyFile(join(root, "benchmarks", file), join(target, "benchmarks", file));
    }
    report.bundles[commit] = hash(await readFile(join(target, "packages/core/dist/index.js")));
    const invoke = async (suite, driver, config = {}) => {
      const result = spawnSync(
        process.execPath,
        ["--expose-gc", join(target, "benchmarks", suite + ".mjs")],
        {
          cwd: target,
          encoding: "utf8",
          maxBuffer: 32 * 1024 * 1024,
          env: {
            ...process.env,
            BENCH_REPEATS: repeats,
            BENCH_WARMUP: warmup,
            BENCH_SIZE: "80",
            BENCH_SIZES: process.env.BENCH_SIZES ?? "1024,102400,1048576",
            BENCH_INITIAL_WARMUP: "30",
            BENCH_DRIVER: driver,
            BENCH_OUTPUT: "",
            ...config,
          },
        },
      );
      if (result.status !== 0) throw new Error(`${commit}/${suite}/${driver}: ${result.stderr}`);
      report.runs.push({ commit, suite, driver, config, result: JSON.parse(result.stdout) });
      await writeFile(
        process.env.BENCH_OUTPUT ||
          join(root, "benchmarks/results/stabilization-qualification.json"),
        JSON.stringify(report, null, 2) + "\n",
      );
      console.log(`${commit} ${suite} ${driver} ${JSON.stringify(config)}`);
    };
    const drivers = ["32befd8", "working-tree"].includes(commit)
      ? ["memory", "disk", "s3-fixture"]
      : ["memory"];
    for (const driver of drivers) {
      const strategies =
        commit === "2208a92" ? ["rule-based"] : ["rule-based", "cost-based", "shadow"];
      if (suites.includes("optimizer"))
        for (const bytes of ["1024", "102400"])
          for (const strategy of strategies)
            await invoke("optimizer", driver, {
              BENCH_OPTIMIZER: strategy,
              BENCH_DOCUMENT_BYTES: bytes,
            });
      if (
        suites.includes("adaptive-materialization") &&
        ["a59d69c", "32befd8", "working-tree"].includes(commit)
      )
        await invoke("adaptive-materialization", driver);
      if (suites.includes("optimizer-workloads") && ["32befd8", "working-tree"].includes(commit)) {
        await invoke("optimizer-workloads", driver);
        await invoke("optimizer-workloads", driver, { BENCH_MIXED: "1" });
      }
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
