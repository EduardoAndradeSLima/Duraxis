import { readFileSync } from "node:fs";
export function deriveEvidence(root) {
  const source = "benchmarks/results/aggregates-2026-12-03.json";
  const report = JSON.parse(readFileSync(`${root}/${source}`, "utf8"));
  const aggregates = report.cases
    .filter((c) => c.workload === "native-index-only-streaming")
    .map((c) => {
      const baseline = report.cases.find(
        (b) =>
          b.driver === c.driver &&
          b.size === c.size &&
          b.documentBytes === c.documentBytes &&
          b.workload === "application-group",
      );
      const environment = report.sources.find(
        (s) =>
          s.configuration.BENCH_DRIVER === c.driver &&
          Number(s.configuration.BENCH_DOCUMENT_BYTES ?? 256) === c.documentBytes,
      );
      const old = baseline.samples[1],
        measured = c.samples[1];
      return {
        id: `aggregate-${c.driver}-${c.size}-${c.documentBytes}`,
        title: `Covering grouped COUNT/SUM: ${c.driver}, ${c.size} records`,
        category: "aggregation",
        driver: c.driver,
        transport: c.transport,
        dataset: { records: c.size, documentPayloadBytes: c.documentBytes, groups: 10 },
        workload:
          "Equivalent low-cardinality grouped COUNT/SUM over category values; sequential application Map versus native covering streaming aggregation",
        baseline: {
          implementation: baseline.workload,
          p50Ms: baseline.p50Ms,
          documentGets: old.documentGets,
          logicalGets: old.gets,
        },
        measured: {
          implementation: c.workload,
          p50Ms: c.p50Ms,
          p95Ms: c.p95Ms,
          p99Ms: c.p99Ms,
          documentGets: measured.documentGets,
          logicalGets: measured.gets,
          accountedPeakWorkingBytes: measured.accountedPeakWorkingBytes,
        },
        improvements: {
          speedup: baseline.p50Ms / c.p50Ms,
          latencyReductionPercent: (1 - c.p50Ms / baseline.p50Ms) * 100,
          logicalGetReductionPercent: (1 - measured.gets / old.gets) * 100,
          documentGetReductionPercent: (1 - measured.documentGets / old.documentGets) * 100,
        },
        environment: {
          runtime: environment.runtime,
          platform: environment.platform,
          commit: environment.commit,
          workingTreeDirty: environment.workingTreeDirty,
        },
        methodology: {
          repetitions: c.repeats,
          statistic: "p50 of three repetitions",
          cache: "OS cache not flushed; query-local bounded index caches",
          sampleForOperationCounts: 1,
        },
        boundaries: [
          "Shared host, not a production capacity study",
          "In-process S3 fixture has no HTTP signing/middleware, network or AWS latency",
          "Logical GETs are not billable AWS requests",
          "Three-sample p95/p99 are coarse observed maxima",
          "Working-tree dirty metadata limits exact clean-commit reproducibility",
        ],
        sources: [
          source,
          "benchmarks/aggregates.mjs",
          "benchmarks/results/aggregates-2026-12-03.md",
        ],
        approvedStatement: `In the recorded ${c.driver} ${c.size}-record grouped workload, covering native aggregation eliminated document GETs (${old.documentGets} to ${measured.documentGets}) and reduced logical GETs from ${old.gets} to ${measured.gets}; this is not an AWS billing or universal latency claim.`,
      };
    });
  const joins = [];
  for (const source of [
    "benchmarks/results/joins-memory-delivery/2026-12-02t15-24-53-709z-13568.json",
    "benchmarks/results/joins-disk-delivery/2026-12-02t15-25-30-427z-31660.json",
    "benchmarks/results/joins-high-fanout-delivery/2026-12-02t15-26-23-331z-14504.json",
  ]) {
    const record = JSON.parse(readFileSync(`${root}/${source}`, "utf8"));
    const lines = record.runs.flatMap((run) =>
      run.stdout
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line)),
    );
    const config = lines.find((line) => line.driver);
    for (const current of lines.filter(
      (line) =>
        line.strategy === "batched-index-join" &&
        line.batchSize === 64 &&
        line.cache === "warm" &&
        !line.selective,
    )) {
      const old = lines.find(
        (line) =>
          line.strategy === "legacy-loader" &&
          line.workload === current.workload &&
          line.cache === "warm" &&
          !line.selective,
      );
      joins.push({
        id: `join-${config.driver}-${config.size}-${config.fanout}-${current.workload}`,
        title: `Native ${current.workload}: ${config.driver}, fanout ${config.fanout}`,
        category: "join",
        driver: config.driver,
        transport: "local",
        dataset: { parents: config.size, fanout: config.fanout, tagsPerChild: config.tagFanout },
        workload: current.workload,
        baseline: {
          implementation: config.legacyDefinition,
          p50Ms: old.p50,
          logicalGets: old.samples[0].reads,
        },
        measured: {
          implementation: "batched-index-join; batch 64",
          p50Ms: current.p50,
          p95Ms: current.p95,
          p99Ms: current.p99,
          logicalGets: current.samples[0].reads,
        },
        improvements: {
          speedup: old.p50 / current.p50,
          latencyReductionPercent: (1 - current.p50 / old.p50) * 100,
          logicalGetReductionPercent: (1 - current.samples[0].reads / old.samples[0].reads) * 100,
        },
        environment: {
          runtime: record.runtime,
          platform: record.platform,
          commit: record.commit,
          workingTreeDirty: record.workingTreeDirty,
        },
        methodology: {
          repetitions: config.repeats,
          cache: config.cacheDefinition,
          statistic: "p50; warm nonselective hydrated graph",
        },
        boundaries: [
          "Equivalent hydrated identity graphs checked; read-only seed",
          "Historical loader algorithm runs on measured Core, not an old release binary",
          "Small sample count; uncontrolled OS caches; regressions retained",
          "No real AWS measurements",
        ],
        sources: [
          source,
          "benchmarks/joins.mjs",
          "docs/engineering-reports/join-benchmarks-2026-12-02.md",
        ],
        approvedStatement: `In the recorded ${config.driver} ${current.workload} workload (parents ${config.size}, fanout ${config.fanout}), native batch-64 p50 was ${current.p50.toFixed(2)} ms versus ${old.p50.toFixed(2)} ms for the historical loader algorithm; this is not a universal latency improvement.`,
      });
    }
  }
  const writesSource = "benchmarks/results/write-path-review.json";
  const writes = JSON.parse(readFileSync(`${root}/${writesSource}`, "utf8"));
  const writeEvidence = writes.comparisons.map((c) => ({
    id: `write-path-${c.workload}-${c.payloadBytes}`,
    title: `Historical ${c.workload}, ${c.payloadBytes}-byte text payload`,
    category: c.workload === "batch-20" ? "batch-mutation" : "write",
    driver: "memory",
    transport: "local",
    dataset: {
      payloadTextBytes: c.payloadBytes,
      documentsPerOperation: c.current.documentsPerOperation,
    },
    workload: c.workload,
    baseline: {
      implementation: c.baseline.implementation,
      p50Ms: c.baseline.latencyMs.p50,
      throughput: c.baseline.throughputDocumentsPerSecond,
    },
    measured: {
      implementation: c.current.implementation,
      p50Ms: c.current.latencyMs.p50,
      p95Ms: c.current.latencyMs.p95,
      p99Ms: c.current.latencyMs.p99,
      throughput: c.current.throughputDocumentsPerSecond,
      sampledAllocatedBytes: c.current.sampledAllocatedBytes,
      sampledPeakHeap: c.current.memory.peakHeap,
    },
    improvements: {
      speedup: c.baseline.latencyMs.p50 / c.current.latencyMs.p50,
      latencyReductionPercent: (1 - c.current.latencyMs.p50 / c.baseline.latencyMs.p50) * 100,
      throughputIncreasePercent:
        (c.current.throughputDocumentsPerSecond / c.baseline.throughputDocumentsPerSecond - 1) *
        100,
    },
    environment: {
      runtime: writes.node,
      platform: writes.platform,
      hardware: null,
      baselineCommit: writes.baselineCommit,
      measuredCommit: null,
    },
    methodology: {
      repetitions: c.current.iterations,
      statistic: "per-operation p50",
      configuration: writes.configuration,
    },
    boundaries: [
      "Historical implementation comparison, not current-release capacity",
      "Hardware/current full commit not recorded in this artifact",
      "Inspector allocation sampling affects timings; payload text excludes additional JSON objects",
    ],
    sources: [
      writesSource,
      "benchmarks/document-paths.mjs",
      "docs/engineering-reports/write-path-review-2026-12-01.md",
    ],
    approvedStatement: `The recorded historical Memory ${c.workload} workload (${c.payloadBytes}-byte text payload) measured p50 ${c.current.latencyMs.p50.toFixed(3)} ms versus ${c.baseline.latencyMs.p50.toFixed(3)} ms; inspect instrumentation and missing metadata before reuse.`,
  }));
  const securitySource = "benchmarks/results/security-hardening-1.0.0.json";
  const security = JSON.parse(readFileSync(`${root}/${securitySource}`, "utf8"));
  const first = security.samples.current[0],
    old = security.samples.baseline[0];
  const securityEvidence = security.summary.map((c) => ({
    id: `hardening-${c.workload}`,
    title: `Hardening comparison: ${c.workload}`,
    category: c.workload.startsWith("tree")
      ? "index"
      : c.workload.includes("get")
        ? "read"
        : c.workload === "batch-20"
          ? "batch-mutation"
          : "operations",
    driver: c.workload.startsWith("disk") ? "disk" : "memory",
    transport: "local",
    dataset: { seedRecords: first.count, iterationsPerRun: c.iterationsPerRun },
    workload: c.workload,
    baseline: {
      implementation: old.commit,
      p50Ms: c.baseline.latencyMs.p50,
      logicalGets: c.baseline.storage?.reads ?? null,
      throughput: c.baseline.operationsPerSecond,
    },
    measured: {
      implementation: first.commit,
      p50Ms: c.current.latencyMs.p50,
      p95Ms: c.current.latencyMs.p95,
      p99Ms: c.current.latencyMs.p99,
      logicalGets: c.current.storage?.reads ?? null,
      throughput: c.current.operationsPerSecond,
      sampledPeakHeap: c.current.peakHeap,
    },
    improvements: {
      speedup: c.baseline.latencyMs.p50 / c.current.latencyMs.p50,
      latencyReductionPercent: (1 - c.current.latencyMs.p50 / c.baseline.latencyMs.p50) * 100,
      logicalGetReductionPercent: c.baseline.storage?.reads
        ? (1 - c.current.storage?.reads / c.baseline.storage?.reads) * 100
        : null,
      throughputIncreasePercent:
        (c.current.operationsPerSecond / c.baseline.operationsPerSecond - 1) * 100,
    },
    environment: {
      runtime: first.node,
      platform: first.os,
      baselineCommit: old.commit,
      measuredCommit: first.commit,
      workingTreeDirty: first.dirty,
    },
    methodology: {
      repetitions: security.samples.current.length,
      statistic: "recorded summary across sequential alternating runs",
      method: security.method,
      instrumentation: first.instrumentation,
    },
    boundaries: security.limitations ?? [
      "Local instrumented comparison; no AWS or actual power-loss test",
    ],
    sources: [
      securitySource,
      "benchmarks/security-hardening.mjs",
      "docs/engineering-reports/security-hardening-1.0.0.md",
    ],
    approvedStatement: `The recorded local ${c.workload} hardening comparison measured p50 ${c.current.latencyMs.p50.toFixed(3)} ms versus ${c.baseline.latencyMs.p50.toFixed(3)} ms; security work changes costs and regressions remain part of the evidence.`,
  }));
  return [...aggregates, ...joins, ...writeEvidence, ...securityEvidence];
}
