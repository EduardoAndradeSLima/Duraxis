import { spawn, spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

export const REQUIRED_SCALES = [1_000, 10_000, 100_000];
export const REQUIRED_DISTRIBUTIONS = ["narrow", "wide-sparse", "skewed"];
export const REQUIRED_CACHE_CONDITIONS = ["cold", "warm"];
export const REQUIRED_MODES = [
  "cpse-json",
  "cpse-segmented",
  "apse-compact",
  "apse-grouped",
  "apse-selective",
  "apse-adaptive",
  "apse-observation-only",
  "apse-observation-off",
];
export const REQUIRED_WORKLOADS = [
  "point",
  "range",
  "projection",
  "join",
  "aggregate",
  "insert",
  "update-index",
  "delete",
  "read-heavy",
  "write-heavy",
  "balanced",
  "mixed",
];

export function parseList(value, fallback, parse = (item) => item) {
  const list = (value ?? fallback.join(",")).split(",").map((item) => parse(item.trim()));
  if (list.some((item) => item === undefined) || new Set(list).size !== list.length)
    throw new Error(`Invalid or duplicate campaign list: ${value}`);
  return list;
}

export function buildCells({ scales, distributions, cacheConditions, drivers, repetitions }) {
  if (scales.some((scale) => !REQUIRED_SCALES.includes(scale)))
    throw new Error(`Unsupported APSE qualification scale: ${scales.join(",")}`);
  if (distributions.some((item) => !REQUIRED_DISTRIBUTIONS.includes(item)))
    throw new Error("Unsupported APSE qualification distribution");
  if (cacheConditions.some((item) => !REQUIRED_CACHE_CONDITIONS.includes(item)))
    throw new Error("Unsupported APSE cache condition");
  if (drivers.some((item) => !["memory", "disk", "s3-test-transport"].includes(item)))
    throw new Error("Only Memory, local Disk, and the S3 SDK test transport are campaign drivers");
  if (!Number.isSafeInteger(repetitions) || repetitions < 1)
    throw new Error("Campaign repetitions must be a positive integer");
  return scales.flatMap((records) =>
    distributions.flatMap((distribution) =>
      cacheConditions.flatMap((cacheCondition) =>
        drivers.map((driver) => ({ records, distribution, cacheCondition, driver, repetitions })),
      ),
    ),
  );
}

export function deriveSeed(records, runIndex) {
  return records * 1_000_003 + runIndex * 97;
}

export function selectModes(requested = REQUIRED_MODES) {
  const modes = typeof requested === "string" ? parseList(requested, REQUIRED_MODES) : requested;
  if (modes.some((mode) => !REQUIRED_MODES.includes(mode)) || new Set(modes).size !== modes.length)
    throw new Error("Unknown qualification mode");
  return modes;
}

export function campaignResultIsComplete(result, { modes, workloads, samples, fingerprint }) {
  return (
    result !== undefined &&
    result.failed !== true &&
    result.integrity === "passed" &&
    result.buildFingerprint === fingerprint &&
    modes.includes(result.mode) &&
    Array.isArray(result.workloads) &&
    workloads.every((name) =>
      result.workloads.some((workload) => workload.name === name && workload.samples >= samples),
    )
  );
}

export function campaignResultKey(result) {
  return [
    result.records,
    result.distribution,
    result.backend,
    result.cacheCondition,
    result.runIndex,
    result.mode,
  ].join("|");
}

export async function runBenchmarkChild(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "",
    stderr = "",
    timedOut = false,
    stdoutLine = "",
    stderrLine = "";
  const collect = (stream, destination, onLine) =>
    stream.on("data", (chunk) => {
      const value = chunk.toString();
      if (destination === "stdout") stdout += value;
      else stderr += value;
      const buffer = destination === "stdout" ? stdoutLine + value : stderrLine + value;
      const lines = buffer.split("\n");
      const tail = lines.pop() ?? "";
      if (destination === "stdout") stdoutLine = tail;
      else stderrLine = tail;
      for (const line of lines) {
        if (onLine) onLine(line);
        (destination === "stdout" ? process.stdout : process.stderr).write(`${line}\n`);
      }
    });
  collect(child.stdout, "stdout");
  collect(child.stderr, "stderr", (line) => {
    try {
      const event = JSON.parse(line);
      if (event.event === "apse-runtime-progress") options.onProgress?.(event);
    } catch {
      // Progress is optional; ordinary stderr remains available in the result.
    }
  });
  let killTimer;
  const timeout = Number(options.timeoutMs ?? 0);
  const timeoutTimer =
    timeout > 0
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
          killTimer = setTimeout(() => child.kill("SIGKILL"), options.killGraceMs ?? 5000);
        }, timeout)
      : undefined;
  return new Promise((resolvePromise, reject) => {
    child.once("error", reject);
    child.once("close", (status, signal) => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (stdoutLine) process.stdout.write(stdoutLine);
      if (stderrLine) process.stderr.write(stderrLine);
      resolvePromise({ status, signal, timedOut, stdout, stderr });
    });
  });
}

async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n");
  await rename(temporary, path);
}

async function qualificationFingerprint() {
  const sources = [
    "benchmarks/bench-apse-runtime.mjs",
    "benchmarks/apse-maintenance-controls.mjs",
    "benchmarks/apse-runtime-benchmark-entry.ts",
    "benchmarks/qualify-apse-maintenance.mjs",
    "packages/core/dist/index.js",
    "packages/core/dist/index.cjs",
    "packages/storage-memory/dist/index.js",
    "packages/storage-disk/dist/index.js",
    "packages/storage-s3/dist/index.js",
  ];
  const hash = createHash("sha256");
  for (const path of sources) {
    hash.update(path);
    hash.update(await readFile(path));
  }
  return hash.digest("hex");
}

function key(result, workload) {
  return [
    result.mode,
    result.records,
    result.distribution,
    result.backend,
    result.cacheCondition,
    workload.name,
    result.runIndex,
  ].join("|");
}

function percentile(sorted, value) {
  return sorted[Math.min(sorted.length - 1, Math.floor(value * sorted.length))];
}

function interval(values) {
  const sorted = [...values].sort((a, b) => a - b),
    mean = values.reduce((sum, value) => sum + value, 0) / values.length,
    variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1),
    standardError = Math.sqrt(variance / values.length),
    t95 = values.length >= 30 ? 1.96 : 2.776;
  return {
    n: values.length,
    median: percentile(sorted, 0.5),
    low95: mean - t95 * standardError,
    high95: mean + t95 * standardError,
  };
}

export function summarizeCampaign(report) {
  const errors = [],
    results = report?.results ?? [];
  if (
    !report?.metadata?.schemaVersion ||
    !report.metadata.commit ||
    !/^[\da-f]{64}$/i.test(report.metadata.fingerprint ?? "")
  )
    errors.push("missing campaign metadata or build fingerprint");
  const cases = new Map();
  for (const result of results) {
    if (!REQUIRED_MODES.includes(result.mode)) errors.push(`unknown mode ${result.mode}`);
    for (const workload of result.workloads ?? []) {
      if (!Number.isSafeInteger(workload.samples) || workload.samples < 30)
        errors.push(`insufficient operation samples for ${result.mode}/${workload.name}`);
      const id = key(result, workload);
      if (cases.has(id)) errors.push(`duplicate case ${id}`);
      cases.set(id, { result, workload });
    }
    if (result.failed)
      errors.push(`failed mode ${result.backend}/${result.mode}/${result.runIndex}`);
    if (
      result.controller?.lastFailure ||
      result.controller?.failure ||
      result.controller?.predictions?.some((prediction) => prediction.failure)
    )
      errors.push(`failed maintenance ${result.backend}/${result.runIndex}`);
    if (result.integrity !== "passed" || !result.logicalStateSha256)
      errors.push(
        `missing integrity or logical hash for ${result.backend}/${result.mode}/${result.runIndex}`,
      );
    if (result.integrity === "passed" && result.buildFingerprint !== report?.metadata?.fingerprint)
      errors.push(
        `build fingerprint mismatch for ${result.backend}/${result.mode}/${result.runIndex}`,
      );
  }
  for (const cell of report?.metadata?.cells ?? [])
    for (let runIndex = 0; runIndex < cell.repetitions; runIndex++)
      for (const mode of report.metadata.selectedModes ?? REQUIRED_MODES)
        for (const workloadName of REQUIRED_WORKLOADS) {
          const found = results.some(
            (result) =>
              result.records === cell.records &&
              result.distribution === cell.distribution &&
              result.backend === cell.driver &&
              result.cacheCondition === cell.cacheCondition &&
              result.runIndex === runIndex &&
              result.mode === mode &&
              result.workloads?.some((workload) => workload.name === workloadName),
          );
          if (!found)
            errors.push(
              `missing ${mode}/${workloadName} in ${JSON.stringify(cell)} run ${runIndex}`,
            );
        }
  const paired = [];
  const modeComparisons = [];
  const fixedPolicyComparisons = [];
  for (const result of results) {
    if (result.mode === "apse-compact") continue;
    const baseline = results.find(
      (candidate) =>
        candidate.mode === "apse-compact" &&
        candidate.records === result.records &&
        candidate.distribution === result.distribution &&
        candidate.backend === result.backend &&
        candidate.cacheCondition === result.cacheCondition &&
        candidate.runIndex === result.runIndex &&
        candidate.logicalStateSha256 === result.logicalStateSha256,
    );
    if (!baseline) continue;
    for (const workload of result.workloads ?? []) {
      const reference = baseline.workloads?.find((item) => item.name === workload.name);
      if (!reference) continue;
      modeComparisons.push({
        scenario: {
          mode: result.mode,
          records: result.records,
          distribution: result.distribution,
          driver: result.backend,
          cache: result.cacheCondition,
          workload: workload.name,
        },
        runIndex: result.runIndex,
        logicalStateMatch: result.logicalStateSha256 === baseline.logicalStateSha256,
        p95DeltaPercent: ((workload.p95Ms - reference.p95Ms) / reference.p95Ms) * 100,
        cpuDeltaUs: workload.cpuUs - reference.cpuUs,
        readWriteBytesDelta:
          (workload.readBytes ?? 0) +
          (workload.writeBytes ?? 0) -
          (reference.readBytes ?? 0) -
          (reference.writeBytes ?? 0),
      });
    }
  }
  const fixedModes = [
    "cpse-json",
    "cpse-segmented",
    "apse-compact",
    "apse-grouped",
    "apse-selective",
  ];
  for (const result of results) {
    if (!fixedModes.includes(result.mode) || result.mode === "cpse-json") continue;
    const baseline = results.find(
      (candidate) =>
        candidate.mode === "cpse-json" &&
        candidate.records === result.records &&
        candidate.distribution === result.distribution &&
        candidate.backend === result.backend &&
        candidate.cacheCondition === result.cacheCondition &&
        candidate.runIndex === result.runIndex,
    );
    if (!baseline) continue;
    const hashesMatch =
      result.logicalStateSha256 && result.logicalStateSha256 === baseline.logicalStateSha256;
    if (!hashesMatch)
      errors.push(
        `fixed-policy logical hash mismatch for ${result.backend}/${result.mode}/${result.runIndex}`,
      );
    for (const workload of result.workloads ?? []) {
      const reference = baseline.workloads?.find((item) => item.name === workload.name);
      if (!reference) continue;
      fixedPolicyComparisons.push({
        scenario: {
          mode: result.mode,
          records: result.records,
          distribution: result.distribution,
          driver: result.backend,
          cache: result.cacheCondition,
          workload: workload.name,
        },
        runIndex: result.runIndex,
        logicalStateMatch: hashesMatch,
        p95DeltaPercent: ((workload.p95Ms - reference.p95Ms) / reference.p95Ms) * 100,
        cpuDeltaUs: workload.cpuUs - reference.cpuUs,
        throughputDeltaPercent:
          ((workload.operationsPerSecond - reference.operationsPerSecond) /
            reference.operationsPerSecond) *
          100,
        readBytesDelta: (workload.readBytes ?? 0) - (reference.readBytes ?? 0),
        writeBytesDelta: (workload.writeBytes ?? 0) - (reference.writeBytes ?? 0),
        readRequestsDelta: (workload.reads ?? 0) - (reference.reads ?? 0),
        writeRequestsDelta: (workload.writes ?? 0) - (reference.writes ?? 0),
        retainedBytesDelta:
          (result.persisted?.coreBytes ?? 0) - (baseline.persisted?.coreBytes ?? 0),
        peakRssDeltaBytes: (workload.peakRssBytes ?? 0) - (reference.peakRssBytes ?? 0),
        treeNodeDelta:
          (result.structure?.indexes?.reduce((sum, index) => sum + index.nodeCount, 0) ?? 0) -
          (baseline.structure?.indexes?.reduce((sum, index) => sum + index.nodeCount, 0) ?? 0),
      });
    }
  }
  for (const { result, workload } of cases.values()) {
    if (result.mode !== "apse-adaptive") continue;
    const base = results.find(
      (candidate) =>
        candidate.mode === "apse-compact" &&
        candidate.records === result.records &&
        candidate.distribution === result.distribution &&
        candidate.backend === result.backend &&
        candidate.cacheCondition === result.cacheCondition &&
        candidate.runIndex === result.runIndex &&
        candidate.logicalStateSha256 === result.logicalStateSha256,
    );
    const control = base?.workloads?.find((item) => item.name === workload.name);
    if (!base || !control) {
      errors.push(`missing paired APSE baseline for ${key(result, workload)}`);
      continue;
    }
    const decision = result.controller?.prediction,
      predictionEvents = result.controller?.predictions ?? [],
      predictedChange =
        predictionEvents.some((event) => Number(event.expectedBenefit) > 0) ||
        Number(decision?.expectedBenefit) > 0 ||
        decision?.state === "committed" ||
        decision?.changed === true,
      selectedAction =
        result.controller?.selectedAction === "committed" ||
        decision?.state === "committed" ||
        decision?.changed === true,
      rewriteMs = result.controller?.maintenanceDurationMs,
      observationMs = result.controller?.observationDurationMs ?? 0,
      horizonOperations = result.controller?.horizonOperations ?? 1000,
      indexStructureUnchanged =
        JSON.stringify(result.controller?.initialIndexStructure ?? null) ===
        JSON.stringify(result.controller?.maintenanceResultIndexStructure ?? null),
      noOpCorrect =
        !selectedAction &&
        result.controller?.initialRecordPolicy === result.controller?.resultingRecordPolicy &&
        indexStructureUnchanged;
    if (predictedChange && !Number.isFinite(rewriteMs))
      errors.push(`missing measured maintenance cost for ${key(result, workload)}`);
    const measuredNetGain =
      (control.p95Ms - (workload.p95Ms + ((rewriteMs ?? 0) + observationMs) / horizonOperations)) /
      control.p95Ms;
    paired.push({
      scenario: {
        records: result.records,
        distribution: result.distribution,
        driver: result.backend,
        cache: result.cacheCondition,
        workload: workload.name,
      },
      runIndex: result.runIndex,
      predictedChange,
      selectedAction,
      predictedDirection: predictedChange ? "improve" : "decline",
      measuredDirection: measuredNetGain > 0 ? "improve" : "regress",
      measuredNetGain,
      baselineP95Ms: control.p95Ms,
      autoP95Ms: workload.p95Ms,
      maintenanceDurationMs: rewriteMs ?? 0,
      observationDurationMs: observationMs,
      noOpCorrect,
    });
  }
  const changed = paired.filter((item) => item.predictedChange),
    directionAgreement = paired.filter((item) => item.predictedChange).length
      ? changed.filter((item) => item.predictedDirection === item.measuredDirection).length /
        changed.length
      : 0,
    medianNetGain = changed.length
      ? [...changed.map((item) => item.measuredNetGain)].sort((a, b) => a - b)[
          Math.floor(changed.length / 2)
        ]
      : null,
    noOps = paired.filter((item) => !item.selectedAction),
    selected = paired.filter((item) => item.selectedAction),
    harmfulChangeRate = selected.length
      ? selected.filter((item) => item.measuredNetGain < 0).length / selected.length
      : null;
  const summaries = new Map();
  for (const item of paired) {
    const id = Object.values(item.scenario).join("|");
    const group = summaries.get(id) ?? { scenario: item.scenario, netGain: [] };
    group.netGain.push(item.measuredNetGain);
    summaries.set(id, group);
  }
  const modeGroups = new Map();
  for (const item of modeComparisons) {
    const id = Object.values(item.scenario).join("|");
    const group = modeGroups.get(id) ?? { scenario: item.scenario, p95DeltaPercent: [] };
    group.p95DeltaPercent.push(item.p95DeltaPercent);
    modeGroups.set(id, group);
  }
  const instrumentation = [];
  for (const observation of results.filter((result) => result.mode === "apse-observation-only")) {
    const off = results.find(
      (result) =>
        result.mode === "apse-observation-off" &&
        result.records === observation.records &&
        result.distribution === observation.distribution &&
        result.backend === observation.backend &&
        result.cacheCondition === observation.cacheCondition &&
        result.runIndex === observation.runIndex &&
        result.logicalStateSha256 === observation.logicalStateSha256,
    );
    if (!off) {
      errors.push(
        `missing observation-off instrumentation pair for ${observation.backend}/${observation.runIndex}`,
      );
      continue;
    }
    for (const workload of observation.workloads ?? []) {
      const control = off.workloads?.find((item) => item.name === workload.name);
      if (!control || !control.p95Ms) {
        errors.push(`missing instrumentation workload ${workload.name}`);
        continue;
      }
      instrumentation.push({
        scenario: {
          records: observation.records,
          distribution: observation.distribution,
          driver: observation.backend,
          cache: observation.cacheCondition,
          workload: workload.name,
        },
        runIndex: observation.runIndex,
        p95WithObservationsMs: workload.p95Ms,
        p95WithoutObservationsMs: control.p95Ms,
        overheadPercent: ((workload.p95Ms - control.p95Ms) / control.p95Ms) * 100,
      });
    }
  }
  const medianInstrumentationOverhead = instrumentation.length
    ? [...instrumentation.map((item) => item.overheadPercent)].sort((a, b) => a - b)[
        Math.floor(instrumentation.length / 2)
      ]
    : null;
  const instrumentationGroups = new Map();
  for (const item of instrumentation) {
    const id = Object.values(item.scenario).join("|");
    const group = instrumentationGroups.get(id) ?? { scenario: item.scenario, overhead: [] };
    group.overhead.push(item.overheadPercent);
    instrumentationGroups.set(id, group);
  }
  const requiredAxes = {
    scales: REQUIRED_SCALES,
    distributions: REQUIRED_DISTRIBUTIONS,
    cacheConditions: REQUIRED_CACHE_CONDITIONS,
    drivers: ["memory", "disk", "s3-test-transport"],
    selectedModes: REQUIRED_MODES,
  };
  const matrixComplete =
    Object.entries(requiredAxes).every(([field, required]) => {
      const actual = new Set(report?.metadata?.[field] ?? []);
      return required.every((value) => actual.has(value));
    }) && Number(report?.metadata?.repetitions) >= 5;
  const expectedCells = (report?.metadata?.scales ?? []).flatMap((records) =>
    (report?.metadata?.distributions ?? []).flatMap((distribution) =>
      (report?.metadata?.cacheConditions ?? []).flatMap((cacheCondition) =>
        (report?.metadata?.drivers ?? []).map((driver) => ({
          records,
          distribution,
          cacheCondition,
          driver,
        })),
      ),
    ),
  );
  const actualCellKeys = new Set(
    (report?.metadata?.cells ?? []).map((cell) =>
      [cell.records, cell.distribution, cell.cacheCondition, cell.driver].join("|"),
    ),
  );
  const missingCells = expectedCells.filter(
    (cell) =>
      !actualCellKeys.has(
        [cell.records, cell.distribution, cell.cacheCondition, cell.driver].join("|"),
      ),
  );
  if (missingCells.length)
    errors.push(`missing campaign grid cells: ${JSON.stringify(missingCells)}`);
  const completeMatrix =
    matrixComplete && missingCells.length === 0 && actualCellKeys.size === expectedCells.length;
  if (!completeMatrix) errors.push("qualification matrix is incomplete");
  const fixedRequiredAxes = {
    scales: REQUIRED_SCALES,
    distributions: REQUIRED_DISTRIBUTIONS,
    cacheConditions: REQUIRED_CACHE_CONDITIONS,
    drivers: ["memory", "disk", "s3-test-transport"],
    selectedModes: fixedModes,
  };
  const fixedAxesComplete =
    Object.entries(fixedRequiredAxes).every(([field, required]) => {
      const actual = new Set(report?.metadata?.[field] ?? []);
      return required.every((value) => actual.has(value));
    }) && Number(report?.metadata?.repetitions) >= 5;
  const fixedPolicyEvidenceComplete =
    fixedAxesComplete &&
    fixedModes.every((mode) => report?.metadata?.selectedModes?.includes(mode)) &&
    fixedPolicyComparisons.length > 0 &&
    fixedPolicyComparisons.every((item) => item.logicalStateMatch);
  return {
    schemaVersion: 1,
    qualified:
      errors.length === 0 &&
      completeMatrix &&
      directionAgreement >= 0.8 &&
      medianNetGain >= 0.1 &&
      medianInstrumentationOverhead !== null &&
      instrumentation.every((item) => item.overheadPercent < 5) &&
      noOps.every((item) => item.noOpCorrect),
    errors,
    gates: {
      minimumIndependentRuns: 5,
      completeRequiredMatrix: completeMatrix,
      directionAgreement: {
        observed: directionAgreement,
        required: 0.8,
        passed: directionAgreement >= 0.8,
      },
      medianNetGain: {
        observed: medianNetGain,
        required: 0.1,
        passed: medianNetGain !== null && medianNetGain >= 0.1,
      },
      noOpCount: noOps.length,
      noOpCorrect: noOps.every((item) => item.noOpCorrect),
      harmfulChangeRate,
      instrumentationP95OverheadPercent: {
        observedMedian: medianInstrumentationOverhead,
        observedMaximum: instrumentation.length
          ? Math.max(...instrumentation.map((item) => item.overheadPercent))
          : null,
        requiredMaximum: 5,
        passed:
          instrumentation.length > 0 && instrumentation.every((item) => item.overheadPercent < 5),
      },
      completeMetadataAndCases: errors.length === 0,
    },
    paired,
    modeComparisons,
    fixedPolicyEvidence: {
      evidenceComplete: fixedPolicyEvidenceComplete,
      releaseDecisionRequired: true,
      comparisons: fixedPolicyComparisons,
      unexplainedSevereLatencyRegressions: fixedPolicyComparisons.filter(
        (item) => item.p95DeltaPercent >= 50,
      ),
      note: "Per-scenario results remain visible; this report does not declare APSE fixed policies stable.",
    },
    modeComparisonScenarios: [...modeGroups.values()].map(({ scenario, p95DeltaPercent }) => ({
      scenario,
      p95DeltaPercent: interval(p95DeltaPercent),
    })),
    instrumentation,
    instrumentationScenarios: [...instrumentationGroups.values()].map(({ scenario, overhead }) => ({
      scenario,
      overheadPercent: interval(overhead),
    })),
    scenarios: [...summaries.values()].map(({ scenario, netGain }) => ({
      scenario,
      netGain: interval(netGain),
    })),
  };
}

if (import.meta.url === new URL(process.argv[1], "file:").href) {
  const output = resolve(process.argv[2] ?? "benchmarks/results/apse-maintenance-campaign.json"),
    scales = parseList(process.env.APSE_CAMPAIGN_SCALES, REQUIRED_SCALES, Number),
    distributions = parseList(process.env.APSE_CAMPAIGN_DISTRIBUTIONS, REQUIRED_DISTRIBUTIONS),
    caches = parseList(process.env.APSE_CAMPAIGN_CACHES, REQUIRED_CACHE_CONDITIONS),
    drivers = parseList(process.env.APSE_CAMPAIGN_DRIVERS, ["memory", "disk", "s3-test-transport"]),
    selectedModes = selectModes(process.env.APSE_CAMPAIGN_MODES),
    repetitions = Number(process.env.APSE_CAMPAIGN_REPETITIONS ?? 5),
    samples = Number(process.env.APSE_CAMPAIGN_SAMPLES ?? 30),
    timeoutMs = Number(process.env.APSE_CAMPAIGN_CELL_TIMEOUT_MS ?? 900_000),
    cells = buildCells({ scales, distributions, cacheConditions: caches, drivers, repetitions });
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000)
    throw new Error("APSE_CAMPAIGN_CELL_TIMEOUT_MS must be at least 1000");
  const fingerprint = await qualificationFingerprint(),
    commit = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim(),
    resumeKey = createHash("sha256")
      .update(
        JSON.stringify({
          fingerprint,
          commit,
          runtime: process.version,
          platform: `${process.platform}/${process.arch}`,
          scales,
          distributions,
          caches,
          drivers,
          selectedModes,
          repetitions,
          samples,
        }),
      )
      .digest("hex");
  let report = {
    metadata: {
      schemaVersion: 2,
      runId: randomUUID(),
      recordedAt: new Date().toISOString(),
      commit,
      runtime: process.version,
      platform: `${process.platform}/${process.arch}`,
      fingerprint,
      resumeKey,
      benchmarkReports: [],
      repetitions,
      samplesPerWorkload: samples,
      scales,
      distributions,
      cacheConditions: caches,
      drivers,
      selectedModes,
      objective: "latency",
      amortizationHorizonOperations: 1000,
      modeOrder: "rotated deterministically by run index",
      cellTimeoutMs: timeoutMs,
      evidenceClass: drivers.includes("s3-test-transport")
        ? "includes S3 SDK fixture; not live AWS"
        : "local driver only",
      cells,
    },
    results: [],
  };
  try {
    const previous = JSON.parse(await readFile(output, "utf8"));
    if (previous.metadata?.resumeKey !== resumeKey)
      throw new Error(
        `Existing campaign artifact has a different fingerprint/configuration: ${output}`,
      );
    report = previous;
    console.log(`Resuming compatible campaign ${report.metadata.runId} from ${output}`);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const persist = () => writeJsonAtomic(output, report);
  await persist();
  for (const cell of cells) {
    const cellId = [cell.records, cell.distribution, cell.driver, cell.cacheCondition].join("-");
    let cellReport = report.metadata.benchmarkReports.find((item) => item.id === cellId);
    if (!cellReport) {
      cellReport = { id: cellId, ...cell, status: "pending", completedModes: [], failures: [] };
      report.metadata.benchmarkReports.push(cellReport);
    }
    cellReport.status = "running";
    await persist();
    for (let runIndex = 0; runIndex < repetitions; runIndex++) {
      const runModes = [...selectedModes];
      if (runModes.length > 1) {
        const offset = (runIndex * 7 + Number(cell.records % runModes.length)) % runModes.length;
        runModes.push(...runModes.splice(0, offset));
      }
      for (const mode of runModes) {
        const expected = {
          records: cell.records,
          distribution: cell.distribution,
          backend: cell.driver,
          cacheCondition: cell.cacheCondition,
          runIndex,
          mode,
        };
        const existing = report.results.find(
          (item) => campaignResultKey(item) === campaignResultKey(expected),
        );
        if (
          campaignResultIsComplete(existing, {
            modes: selectedModes,
            workloads: REQUIRED_WORKLOADS,
            samples,
            fingerprint,
          })
        )
          continue;
        const artifact = `${output}.raw/${cellId}/${runIndex}-${mode}.json`,
          event = {
            cell: cellId,
            runIndex,
            mode,
            stage: "starting",
            updatedAt: new Date().toISOString(),
          };
        cellReport.active = event;
        await persist();
        let progressWrite = Promise.resolve();
        const child = await runBenchmarkChild(
          process.execPath,
          ["benchmarks/bench-apse-runtime.mjs", artifact],
          {
            cwd: process.cwd(),
            timeoutMs,
            env: {
              ...process.env,
              APSE_RUNTIME_ISOLATED_CHILD: "1",
              APSE_RUNTIME_RECORDS: String(cell.records),
              APSE_RUNTIME_REPETITIONS: "1",
              APSE_RUNTIME_RUN_INDEX: String(runIndex),
              APSE_RUNTIME_SAMPLES: String(samples),
              APSE_RUNTIME_DISTRIBUTION: cell.distribution,
              APSE_RUNTIME_CACHE: cell.cacheCondition,
              APSE_RUNTIME_DRIVERS: cell.driver,
              APSE_RUNTIME_MODES: mode,
              APSE_RUNTIME_PROGRESS: "1",
            },
            onProgress(progress) {
              Object.assign(event, progress, { updatedAt: new Date().toISOString() });
              progressWrite = progressWrite.then(persist);
            },
          },
        );
        await progressWrite;
        const childReport = await readFile(artifact, "utf8")
            .then((value) => JSON.parse(value))
            .catch(() => undefined),
          measured = childReport?.results?.[0],
          succeeded = child.status === 0 && !child.timedOut && measured?.integrity === "passed";
        const result = measured ?? { ...expected, workloads: [] };
        Object.assign(result, expected, {
          buildFingerprint: fingerprint,
          runFingerprint: childReport?.fingerprints,
          artifact,
          ...(succeeded
            ? { failed: false }
            : {
                failed: true,
                integrity: measured?.integrity ?? "failed",
                failure: child.timedOut
                  ? `cell timeout after ${timeoutMs}ms at ${event.stage}`
                  : `benchmark child exited ${child.status ?? child.signal} at ${event.stage}`,
                stderrTail: child.stderr.slice(-4000),
              }),
        });
        report.results = report.results.filter(
          (item) => campaignResultKey(item) !== campaignResultKey(result),
        );
        report.results.push(result);
        cellReport.active = undefined;
        if (succeeded) {
          cellReport.completedModes.push(`${runIndex}/${mode}`);
          cellReport.completedModes = [...new Set(cellReport.completedModes)];
          cellReport.failures = cellReport.failures.filter(
            (failure) => failure.runIndex !== runIndex || failure.mode !== mode,
          );
        } else {
          cellReport.failures = cellReport.failures.filter(
            (failure) => failure.runIndex !== runIndex || failure.mode !== mode,
          );
          cellReport.failures.push({
            runIndex,
            mode,
            timedOut: child.timedOut,
            status: child.status,
            phase: event.stage,
            artifact,
          });
        }
        await persist();
      }
    }
    cellReport.status = cellReport.failures.length ? "incomplete" : "complete";
    cellReport.artifact = `${output}.raw/${cellId}`;
    await persist();
  }
  const summary = summarizeCampaign(report);
  await writeJsonAtomic(output, report);
  await writeJsonAtomic(output.replace(/\.json$/, ".summary.json"), summary);
  console.log(
    `Wrote ${report.results.length} mode runs to ${output}; qualified=${summary.qualified}; open errors=${summary.errors.length}`,
  );
}
