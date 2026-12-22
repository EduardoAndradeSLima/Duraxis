import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { classify, changedFiles } from "./detect-changes.mjs";
import { trustedRun, validGate } from "./release-eligibility.mjs";
import {
  assertPublicMethodArities,
  assertRuntimeExportsCompatible,
} from "../qualification/cpse-public-api-policy.mjs";
function assertDiagnosticPath(stderr, path) {
  assert.ok(stderr.replaceAll("\\", "/").includes(path), `Missing diagnostic path: ${path}`);
}
test("diagnostic path comparison accepts both separators and preserves case", () => {
  for (const diagnostic of [
    ".github/PULL_REQUEST_TEMPLATE.md: missing path: absent.md",
    ".github\\PULL_REQUEST_TEMPLATE.md: missing path: absent.md",
  ]) {
    assertDiagnosticPath(diagnostic, ".github/PULL_REQUEST_TEMPLATE.md");
    assert.throws(() => assertDiagnosticPath(diagnostic, ".github/pull_request_template.md"));
    assert.throws(() => assertDiagnosticPath(diagnostic, ".github/OTHER.md"));
  }
});
test("conservative change detection, deleted and renamed sources, missing history", () => {
  assert.equal(classify(["docs/guide.md", "packages/core/CHANGELOG.md"]), "documentation-only");
  for (const files of [
    [],
    ["docs/script.js"],
    ["unknown.md"],
    ["pnpm-lock.yaml"],
    [".changeset/change.md"],
    ["README.md", "src/old.ts"],
  ])
    assert.equal(classify(files), "comprehensive");
  assert.deepEqual(
    changedFiles({ before: "a".repeat(40) }, "push", () => {
      throw Error("shallow");
    }),
    [],
  );
  assert.deepEqual(
    changedFiles({ before: "a".repeat(40) }, "push", () => "old.ts\0docs/new.md\0"),
    ["old.ts", "docs/new.md"],
  );
});
test("release trust and gate fail closed", () => {
  const run = {
    event: "push",
    status: "completed",
    head_branch: "main",
    head_repository: { full_name: "owner/repo" },
    conclusion: "success",
    head_sha: "abc",
  };
  assert.equal(trustedRun(run, "owner/repo", "abc"), true);
  for (const change of [
    { event: "pull_request" },
    { event: "workflow_dispatch" },
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { head_branch: "release" },
    { head_sha: "stale" },
    { head_repository: { full_name: "fork/repo" } },
  ])
    assert.equal(trustedRun({ ...run, ...change }, "owner/repo", "abc"), false);
  const jobs = [
    "changes",
    "validate",
    "docs-examples",
    "compatibility",
    "physical-compatibility",
    "quality-security",
    "ci-gate",
  ].map((name) => ({ name, status: "completed", conclusion: "success" }));
  assert.equal(validGate(jobs), true);
  for (const conclusion of ["skipped", "failure", "cancelled", null])
    assert.equal(
      validGate(jobs.map((j) => (j.name === "validate" ? { ...j, conclusion } : j))),
      false,
    );
  assert.equal(validGate([]), false);
});

test("CPSE runtime compatibility permits only declared additive exports", () => {
  const baseline = ["DuraxisDatabase", "createDatabase", "legacyValue"],
    allowed = [...baseline, "PHYSICAL_COMPOSITION_CATALOG", "physicalCompositionMaturity"];
  assert.doesNotThrow(() => assertRuntimeExportsCompatible(baseline, allowed));
  assert.throws(
    () => assertRuntimeExportsCompatible(baseline, [...allowed, "unexpectedPublicExport"]),
    /Unexpected runtime exports were added/,
  );
  assert.throws(
    () =>
      assertRuntimeExportsCompatible(
        baseline,
        allowed.filter((name) => name !== "createDatabase"),
      ),
    /Existing CPSE runtime exports were removed/,
  );
  assert.throws(
    () => assertRuntimeExportsCompatible(baseline, [...baseline, "physicalCompositionMaturity"]),
    /An intended additive runtime export is missing/,
  );
  assert.throws(
    () => assertRuntimeExportsCompatible([...baseline, "PHYSICAL_COMPOSITION_CATALOG"], allowed),
    /already exists in the CPSE baseline/,
  );
});

test("CPSE runtime compatibility checks public method arity and ignores private implementation methods", () => {
  const baseline = { publicRead(value) {}, privateTraverse(a, b) {} },
    current = { publicRead(value) {}, privateTraverse(a, b, internalContext) {} };
  assert.doesNotThrow(() =>
    assertPublicMethodArities("Example", baseline, current, ["publicRead"]),
  );
  assert.throws(
    () =>
      assertPublicMethodArities("Example", baseline, { publicRead(value, options) {} }, [
        "publicRead",
      ]),
    /Example.publicRead: public method arity/,
  );
});
test("permanent docs reject existing and consumed Changesets, retain README/config", () => {
  const dir = mkdtempSync(join(tmpdir(), "duraxis-docs-"));
  try {
    for (const name of [".changeset", "docs", "benchmarks", "packages"]) mkdirSync(join(dir, name));
    writeFileSync(join(dir, ".changeset/README.md"), "# Changesets\n");
    writeFileSync(join(dir, ".changeset/config.json"), "{}");
    writeFileSync(join(dir, ".changeset/existing.md"), "release");
    for (const target of ["existing.md", "consumed.md"]) {
      writeFileSync(join(dir, "README.md"), `[release](.changeset/${target})`);
      const result = spawnSync(process.execPath, [resolve("scripts/check-doc-links.mjs"), dir], {
        encoding: "utf8",
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /consumable Changesets/);
    }
    writeFileSync(
      join(dir, "README.md"),
      "[guide](.changeset/README.md) [config](.changeset/config.json)",
    );
    assert.equal(
      spawnSync(process.execPath, [resolve("scripts/check-doc-links.mjs"), dir]).status,
      0,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("community documents and PR templates reject broken local links", () => {
  const dir = mkdtempSync(join(tmpdir(), "duraxis-community-"));
  try {
    for (const name of [".changeset", "docs", "benchmarks", "packages", ".github"])
      mkdirSync(join(dir, name));
    writeFileSync(join(dir, "README.md"), "# Project\n");
    for (const path of [
      "CONTRIBUTING.md",
      "CODE_OF_CONDUCT.md",
      "SECURITY.md",
      "SUPPORT.md",
      "GOVERNANCE.md",
      ".github/PULL_REQUEST_TEMPLATE.md",
    ]) {
      writeFileSync(join(dir, path), "[missing](absent.md)");
      const result = spawnSync(process.execPath, [resolve("scripts/check-doc-links.mjs"), dir], {
        encoding: "utf8",
      });
      assert.equal(result.status, 1);
      assertDiagnosticPath(result.stderr, path);
      writeFileSync(join(dir, path), "# Community\n");
    }
    assert.equal(
      spawnSync(process.execPath, [resolve("scripts/check-doc-links.mjs"), dir]).status,
      0,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("structural publication policy rejects unsafe workflow changes", async () => {
  const { loadPolicy, validatePolicy } = await import("../security/check-release-security.mjs");
  const [workflows, setup] = loadPolicy();
  validatePolicy(workflows, setup);
  for (const mutate of [
    (w) => (w["publish.yml"].on.push = { branches: ["main"] }),
    (w) => (w["publish.yml"].jobs.publish.environment = "other"),
    (w) => (w["publish.yml"].jobs.publish.needs = ["mode"]),
    (w) => (w["publish.yml"].jobs.publish.steps[0].with.ref = "main"),
    (w) => w["publish.yml"].jobs.publish.steps.push({ env: { NPM_TOKEN: "unsafe" } }),
    (w) => (w["ci.yml"].jobs.validate.steps[0].uses = "actions/checkout@main"),
    (w) => w["publish.yml"].jobs.mode.steps.splice(1, 1),
  ]) {
    const copy = structuredClone(workflows);
    mutate(copy);
    assert.throws(() => validatePolicy(copy, setup));
  }
});

test("CI gate permits only intentional documentation skips", async () => {
  const { evaluate, gateReport } = await import("./gate.mjs");
  const jobs = Object.fromEntries(
    [
      "changes",
      "validate",
      "docs-examples",
      "compatibility",
      "physical-compatibility",
      "quality-security",
    ].map((name) => [name, { result: "success" }]),
  );
  jobs.changes = {
    result: "success",
    outputs: { physical_compatibility: "true", docs_examples: "false" },
  };
  assert.equal(evaluate(jobs), true);
  assert.equal(evaluate({ ...jobs, "docs-examples": { result: "skipped" } }), true);
  const examplesSkipped = gateReport(
    { ...jobs, "docs-examples": { result: "skipped" } },
    { eventName: "push" },
  );
  assert.equal(examplesSkipped.passed, true);
  assert.match(examplesSkipped.lines.join("\n"), /validate already ran validate:docs:examples/);
  const docs = {
    ...jobs,
    changes: {
      result: "success",
      outputs: {
        functional: "false",
        classification: "documentation-only",
        docs_examples: "false",
        physical_compatibility: "false",
      },
    },
    validate: { result: "skipped" },
    "docs-examples": { result: "skipped" },
    compatibility: { result: "skipped" },
    "physical-compatibility": { result: "skipped" },
  };
  assert.equal(evaluate(docs, { eventName: "pull_request" }), true);
  assert.equal(evaluate(docs), false);
  assert.equal(
    evaluate({ ...docs, "quality-security": { result: "failure" } }, { eventName: "pull_request" }),
    false,
  );
  const failedJob = gateReport(
    { ...jobs, "quality-security": { result: "failure" } },
    { eventName: "push" },
  );
  assert.match(failedJob.lines.join("\n"), /Root job failure\(s\): quality-security \(failure\)/);
  assert.match(failedJob.lines.join("\n"), /Downstream gate failure/);
  for (const result of ["skipped", "failure", "cancelled"])
    assert.equal(evaluate({ ...jobs, validate: { result } }), false);
  assert.equal(evaluate({}), false);
});
