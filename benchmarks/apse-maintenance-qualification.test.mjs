import test from "node:test";
import assert from "node:assert/strict";
import {
  REQUIRED_MODES,
  REQUIRED_WORKLOADS,
  buildCells,
  campaignResultIsComplete,
  campaignResultKey,
  deriveSeed,
  parseList,
  selectModes,
  summarizeCampaign,
  runBenchmarkChild,
} from "./qualify-apse-maintenance.mjs";
import { waitForMaintenanceDrain } from "./apse-maintenance-controls.mjs";

test("maintenance drain advances a queued cooldown turn without a missed wakeup", async () => {
  let queued = true;
  setImmediate(() => (queued = false));
  const drained = await waitForMaintenanceDrain({
    getTask: () => undefined,
    hasQueuedWork: () => queued,
  });
  assert.equal(drained, 1);
  assert.equal(queued, false);
});

function fixture({ noOp = false, hashMismatch = false, failed = false, omit } = {}) {
  const results = [];
  for (let runIndex = 0; runIndex < 5; runIndex++)
    for (const mode of REQUIRED_MODES) {
      if (omit === `${runIndex}/${mode}/${REQUIRED_WORKLOADS[0]}`) continue;
      results.push({
        mode,
        backend: "memory",
        records: 1000,
        distribution: "narrow",
        cacheCondition: "warm",
        runIndex,
        logicalStateSha256: hashMismatch && mode === "apse-compact" ? "mismatch" : "same",
        buildFingerprint: "a".repeat(64),
        integrity: "passed",
        controller:
          mode === "apse-adaptive"
            ? {
                prediction: {
                  state: noOp ? "deferred" : "committed",
                  expectedBenefit: noOp ? 0 : 1,
                },
                initialRecordPolicy: "compact",
                resultingRecordPolicy: "compact",
                initialIndexStructure: [{ policy: "p16k" }],
                maintenanceResultIndexStructure: [{ policy: "p16k" }],
                maintenanceDurationMs: noOp ? 0 : 10,
                ...(failed ? { lastFailure: "storage failure" } : {}),
              }
            : undefined,
        workloads: REQUIRED_WORKLOADS.map((name) => ({
          name,
          samples: 30,
          p95Ms: mode === "apse-adaptive" ? 8 : mode === "apse-observation-only" ? 10.1 : 10,
        })),
      });
    }
  return {
    metadata: {
      schemaVersion: 1,
      commit: "fixture-commit",
      fingerprint: "a".repeat(64),
      cells: [
        {
          records: 1000,
          distribution: "narrow",
          cacheCondition: "warm",
          driver: "memory",
          repetitions: 5,
        },
      ],
    },
    results,
  };
}

test("campaign controls produce deterministic scale and seed selection", () => {
  assert.deepEqual(
    buildCells({
      scales: [1000],
      distributions: ["narrow"],
      cacheConditions: ["cold", "warm"],
      drivers: ["memory"],
      repetitions: 5,
      selectedModes: REQUIRED_MODES,
    }),
    ["cold", "warm"].map((cacheCondition) => ({
      records: 1000,
      distribution: "narrow",
      cacheCondition,
      driver: "memory",
      repetitions: 5,
    })),
  );
  assert.equal(deriveSeed(1000, 2), deriveSeed(1000, 2));
  assert.notEqual(deriveSeed(1000, 2), deriveSeed(1000, 3));
  assert.deepEqual(selectModes("cpse-json,apse-adaptive"), ["cpse-json", "apse-adaptive"]);
  assert.throws(() => selectModes("unknown-mode"), /Unknown qualification mode/);
  assert.equal(
    buildCells({
      scales: [1000],
      distributions: ["narrow"],
      cacheConditions: ["cold"],
      drivers: ["memory"],
      repetitions: 1,
    }).length,
    1,
  );
  assert.deepEqual(parseList("1000,10000", [1], Number), [1000, 10000]);
});

test("campaign resumes only complete fingerprint-matched cases", () => {
  const complete = {
    records: 1000,
    distribution: "narrow",
    backend: "memory",
    cacheCondition: "warm",
    runIndex: 0,
    mode: "apse-compact",
    buildFingerprint: "fingerprint",
    integrity: "passed",
    workloads: REQUIRED_WORKLOADS.map((name) => ({ name, samples: 30 })),
  };
  assert.equal(
    campaignResultIsComplete(complete, {
      modes: REQUIRED_MODES,
      workloads: REQUIRED_WORKLOADS,
      samples: 30,
      fingerprint: "fingerprint",
    }),
    true,
  );
  assert.equal(campaignResultKey(complete), "1000|narrow|memory|warm|0|apse-compact");
  assert.equal(
    campaignResultIsComplete(complete, {
      modes: REQUIRED_MODES,
      workloads: REQUIRED_WORKLOADS,
      samples: 30,
      fingerprint: "different",
    }),
    false,
  );
  complete.workloads[0].samples = 5;
  assert.equal(
    campaignResultIsComplete(complete, {
      modes: REQUIRED_MODES,
      workloads: REQUIRED_WORKLOADS,
      samples: 30,
      fingerprint: "fingerprint",
    }),
    false,
  );
});

test("campaign child timeout is bounded and observable", async () => {
  const result = await runBenchmarkChild(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    timeoutMs: 25,
    killGraceMs: 1000,
  });
  assert.equal(result.timedOut, true);
});

test("summarizer pairs independent outcomes, accounts rewrite cost and evaluates gates", () => {
  const summary = summarizeCampaign(fixture());
  assert.deepEqual(summary.errors, ["qualification matrix is incomplete"]);
  assert.equal(summary.gates.directionAgreement.observed, 1);
  assert.ok(summary.gates.medianNetGain.observed >= 0.1);
  assert.ok(summary.gates.instrumentationP95OverheadPercent.observedMedian < 5);
  assert.ok(summary.modeComparisons.some((item) => item.scenario.mode === "cpse-json"));
  assert.equal(summary.qualified, false);
  assert.equal(summary.gates.completeRequiredMatrix, false);
  assert.equal(summary.errors.at(-1), "qualification matrix is incomplete");
});

test("summarizer fails closed for missing cases, hash mismatches and maintenance failures", () => {
  assert.equal(
    summarizeCampaign(fixture({ omit: `0/apse-adaptive/${REQUIRED_WORKLOADS[0]}` })).qualified,
    false,
  );
  assert.ok(
    summarizeCampaign(fixture({ omit: `0/apse-adaptive/${REQUIRED_WORKLOADS[0]}` })).errors.some(
      (error) => error.includes("missing apse-adaptive"),
    ),
  );
  assert.ok(
    summarizeCampaign(fixture({ hashMismatch: true })).errors.some((error) =>
      error.includes("missing paired APSE baseline"),
    ),
  );
  assert.ok(
    summarizeCampaign(fixture({ failed: true })).errors.some((error) =>
      error.includes("failed maintenance"),
    ),
  );
  const failedMode = fixture();
  failedMode.results.find((result) => result.mode === "cpse-json").failed = true;
  assert.ok(
    summarizeCampaign(failedMode).errors.some((error) =>
      error.includes("failed mode memory/cpse-json/0"),
    ),
  );
  const missingSamples = fixture();
  missingSamples.results[0].workloads[0].samples = 5;
  assert.ok(
    summarizeCampaign(missingSamples).errors.some((error) =>
      error.includes("insufficient operation samples"),
    ),
  );
});

test("summarizer reports no-op correctness and does not count no-op decisions as gains", () => {
  const summary = summarizeCampaign(fixture({ noOp: true }));
  assert.equal(summary.gates.noOpCount, REQUIRED_WORKLOADS.length * 5);
  assert.equal(summary.gates.noOpCorrect, true);
  assert.equal(summary.gates.medianNetGain.observed, null);
  assert.equal(summary.qualified, false);
});

test("summarizer rejects a no-op whose observed physical policy changed", () => {
  const report = fixture({ noOp: true });
  for (const result of report.results)
    if (result.mode === "apse-adaptive") result.controller.resultingRecordPolicy = "grouped";
  const summary = summarizeCampaign(report);
  assert.equal(summary.gates.noOpCorrect, false);
  assert.equal(summary.qualified, false);
});
