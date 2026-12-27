import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve, win32 } from "node:path";
import { spawnSync } from "node:child_process";
import { changedFiles, validationPlan } from "./detect-changes.mjs";
import { evaluate, requiredJobs } from "./gate.mjs";
import { trustedRun, validGate, verifyRelease } from "./release-eligibility.mjs";
import { loadPolicy, validatePolicy } from "../security/check-release-security.mjs";
import { scanDestination } from "../security/scan-destination.mjs";

for (const [platform, paths, directory] of [
  ["Windows", win32, "C:\\Temp\\scan"],
  ["POSIX", posix, "/tmp/scan"],
]) {
  test(`secret scan confines repository files to the staging directory on ${platform}`, () => {
    for (const file of ["README.md", "docs/guia de contribuição.md"])
      assert.equal(scanDestination(directory, file, paths), paths.join(directory, file));

    for (const file of [".", "../outside", "../scan-copy/file"])
      assert.throws(() => scanDestination(directory, file, paths), /Invalid repository path/);
  });
}

test("secret scan uses native paths by default", () => {
  const directory = resolve(tmpdir(), "scan");
  assert.equal(scanDestination(directory, "docs/guide.md"), join(directory, "docs/guide.md"));
});

const repository = "Joaopdiasventura/Duraxis";
const sha = "a".repeat(40);
const run = {
  id: 41,
  status: "completed",
  conclusion: "success",
  event: "push",
  head_sha: sha,
  head_branch: "main",
  head_repository: { full_name: repository },
};
const successfulJobs = () =>
  [...requiredJobs, "ci-gate"].map((name) => ({
    name,
    status: "completed",
    conclusion: "success",
  }));
const results = () =>
  Object.fromEntries(
    requiredJobs
      .map((name) => [name, { result: "success" }])
      .concat([
        [
          "changes",
          {
            result: "success",
            outputs: {
              functional: "true",
              classification: "comprehensive",
              docs_examples: "false",
              physical_compatibility: "true",
            },
          },
        ],
      ]),
  );
function fixture({
  jobs = successfulJobs(),
  runs = [run],
  head = sha,
  finalHead = head,
  totalCount = jobs.length,
  eventName = "workflow_run",
  event = { workflow_run: run },
  error,
} = {}) {
  const requests = [];
  let headRequests = 0;
  return {
    requests,
    check: () =>
      verifyRelease({
        repository,
        eventName,
        sha,
        event,
        api: async (path) => {
          requests.push(path);
          if (error) throw error;
          if (path === "git/ref/heads/main")
            return { object: { sha: headRequests++ ? finalHead : head } };
          if (path === `actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=100`)
            return { workflow_runs: runs };
          if (path === `actions/runs/${run.id}/jobs?per_page=100`)
            return { jobs, total_count: totalCount };
          throw Error(`Unexpected eligibility request: ${path}`);
        },
      }),
  };
}

test("docs without examples skip functional suites; changed examples run without the full suite", () => {
  assert.equal(validationPlan(["README.md"], "pull_request").docsExamples, true);
  assert.equal(
    validationPlan(["docs/architecture/overview.md"], "pull_request").docsExamples,
    false,
  );
  const docs = [
    "README.md",
    "CONTRIBUTING.md",
    "docs/guide.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
  ];
  assert.deepEqual(validationPlan(docs, "pull_request"), {
    classification: "documentation-only",
    functional: false,
    docsExamples: true,
    physicalCompatibility: false,
  });
  assert.deepEqual(validationPlan(["docs/architecture/overview.md"], "pull_request"), {
    classification: "documentation-only",
    functional: false,
    docsExamples: false,
    physicalCompatibility: false,
  });
  for (const changed of [
    ["docs/examples/core.ts"],
    ["docs/getting-started/quick-start.md"],
    ["README.md"],
    ["packages/core/README.md"],
    ["docs/examples/core.ts", "docs/examples/new-core.ts"],
  ]) {
    const plan = validationPlan(changed, "pull_request");
    assert.equal(plan.functional, false);
    assert.equal(plan.docsExamples, true);
  }
  for (const event of ["push", "workflow_dispatch", undefined, "unknown"])
    assert.equal(validationPlan(docs, event).functional, true);
  for (const path of [
    "packages/core/src/index.ts",
    ".github/workflows/ci.yml",
    ".github/dependabot.yml",
    ".github/CODEOWNERS",
    "scripts/security/check-release-security.mjs",
    "scripts/ci/gate.mjs",
    "pnpm-lock.yaml",
    "package.json",
    ".changeset/config.json",
    "docs/unknown.json",
    "unknown.md",
  ])
    assert.deepEqual(validationPlan([path], "pull_request"), {
      classification: "comprehensive",
      functional: true,
      docsExamples: false,
      physicalCompatibility: true,
    });
  assert.equal(validationPlan([], "pull_request").functional, true);
  assert.equal(validationPlan([], "pull_request").physicalCompatibility, true);
});

test("physical compatibility routing covers API, persistence, dependencies, workflows, and tooling", () => {
  for (const path of [
    "packages/core/src/persistence/manifest.ts",
    "packages/storage-disk/src/driver.ts",
    "packages/core/package.json",
    "packages/orm/src/index.ts",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "package.json",
    "tsconfig.base.json",
    ".github/workflows/ci.yml",
    "scripts/qualification/qualify-cpse-compatibility.mjs",
    "scripts/ci/gate.mjs",
  ])
    assert.equal(validationPlan([path], "pull_request").physicalCompatibility, true, path);
  for (const event of ["push", "workflow_dispatch", undefined])
    assert.equal(validationPlan(["docs/guide.md"], event).physicalCompatibility, true);
  const rename = changedFiles(
    { pull_request: { base: { sha: "a".repeat(40) } } },
    "pull_request",
    (...args) => {
      if (args[0] === "merge-base") return "b".repeat(40);
      assert.ok(args.includes("--no-renames"));
      return "docs/getting-started/quick-start.md\0docs/getting-started/start.md\0";
    },
  );
  assert.deepEqual(rename, [
    "docs/getting-started/quick-start.md",
    "docs/getting-started/start.md",
  ]);
  assert.equal(validationPlan(rename, "pull_request").docsExamples, true);
});

test("CI gate rejects missing/cancelled jobs and unproved skips for every mandatory job", () => {
  const docs = results();
  docs.changes.outputs = {
    functional: "false",
    classification: "documentation-only",
    docs_examples: "false",
    physical_compatibility: "false",
  };
  docs.validate.result = docs.compatibility.result = "skipped";
  docs["physical-compatibility"].result = "skipped";
  docs["docs-examples"].result = "skipped";
  assert.equal(evaluate(docs, { eventName: "pull_request" }), true);
  for (const eventName of ["push", "workflow_dispatch", undefined])
    assert.equal(evaluate(docs, { eventName }), false);
  for (const outputs of [
    {},
    { functional: "false" },
    { classification: "documentation-only" },
    { functional: "false", classification: "unknown" },
    { functional: "true", classification: "documentation-only" },
    {
      functional: "false",
      classification: "documentation-only",
      docs_examples: "true",
      physical_compatibility: "false",
    },
  ])
    assert.equal(
      evaluate({ ...docs, changes: { result: "success", outputs } }, { eventName: "pull_request" }),
      false,
    );
  for (const name of requiredJobs.filter((item) => item !== "docs-examples")) {
    const absent = results();
    delete absent[name];
    assert.equal(evaluate(absent), false);
    for (const result of ["failure", "cancelled", "skipped", undefined]) {
      const jobs = results();
      jobs[name].result = result;
      assert.equal(evaluate(jobs), false);
    }
  }
  const failedExamples = results();
  failedExamples["docs-examples"].result = "failure";
  assert.equal(evaluate(failedExamples), false);
  const functionalWithExamples = results();
  functionalWithExamples.changes.outputs = {
    functional: "true",
    classification: "comprehensive",
    docs_examples: "true",
    physical_compatibility: "true",
  };
  functionalWithExamples["docs-examples"].result = "skipped";
  assert.equal(evaluate(functionalWithExamples, { eventName: "pull_request" }), true);
  const missingExamples = results();
  delete missingExamples["docs-examples"];
  assert.equal(evaluate(missingExamples), false);
  for (const result of ["failure", "cancelled", "skipped", undefined]) {
    const physical = results();
    physical["physical-compatibility"].result = result;
    assert.equal(evaluate(physical), false);
  }
  const skippedUnexpectedly = results();
  skippedUnexpectedly.changes.outputs.physical_compatibility = "false";
  skippedUnexpectedly["physical-compatibility"].result = "skipped";
  assert.equal(evaluate(skippedUnexpectedly), false);
});

test("documentation main push can process pending Changesets but cannot publish with skipped functionality", async () => {
  assert.equal(validationPlan(["docs/guide.md"], "push").functional, true);
  const good = fixture();
  assert.deepEqual(await good.check(), { sha, runId: run.id });
  assert.ok(good.requests.includes(`actions/runs/${run.id}/jobs?per_page=100`));
  for (const name of [...requiredJobs, "ci-gate"]) {
    for (const conclusion of ["skipped", "failure", "cancelled", null]) {
      const jobs = successfulJobs();
      jobs.find((j) => j.name === name).conclusion = conclusion;
      if (name === "docs-examples" && conclusion === "skipped") {
        assert.equal(validGate(jobs), true);
        continue;
      }
      assert.equal(validGate(jobs), false);
      await assert.rejects(fixture({ jobs }).check(), /Complete successful CI gate/);
    }
    const absent = successfulJobs().filter((j) => j.name !== name);
    await assert.rejects(fixture({ jobs: absent }).check(), /Complete successful CI gate/);
  }
});

test("release eligibility fails closed on forks, failed CI, dispatch-only evidence and stale SHAs", async () => {
  for (const change of [
    { event: "pull_request" },
    { event: "workflow_dispatch" },
    { head_repository: { full_name: "fork/Duraxis" } },
    { head_branch: "changeset-release/main" },
    { head_sha: "b".repeat(40) },
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { status: "in_progress" },
  ]) {
    const candidate = { ...run, ...change };
    assert.equal(trustedRun(candidate, repository, sha), false);
    await assert.rejects(
      fixture({ runs: [candidate], eventName: "workflow_dispatch", event: {} }).check(),
      /Successful trusted main CI/,
    );
    await assert.rejects(
      fixture({ event: { workflow_run: candidate } }).check(),
      /Untrusted triggering CI/,
    );
  }
  await assert.rejects(fixture({ head: "b".repeat(40) }).check(), /stale/);
  await assert.rejects(fixture({ finalHead: "b".repeat(40) }).check(), /advanced/);
  await assert.rejects(fixture({ runs: [] }).check(), /Successful trusted main CI/);
  await assert.rejects(
    fixture({ event: { workflow_run: { ...run, id: 99 } } }).check(),
    /Successful trusted main CI/,
  );
  assert.deepEqual(await fixture({ eventName: "workflow_dispatch", event: {} }).check(), {
    sha,
    runId: run.id,
  });
});

test("truncated/duplicate API evidence and API failures cannot authorize publication", async () => {
  await assert.rejects(fixture({ totalCount: 101 }).check(), /Complete successful CI gate/);
  const jobs = [...successfulJobs(), { ...successfulJobs()[1] }];
  await assert.rejects(fixture({ jobs }).check(), /Complete successful CI gate/);
  jobs[0].status = "in_progress";
  assert.equal(validGate(jobs), false);
  await assert.rejects(fixture({ error: Error("API unavailable") }).check(), /API unavailable/);
  for (const bad of [
    { repository: "fork/Duraxis" },
    { eventName: "pull_request" },
    { sha: "unknown" },
  ])
    await assert.rejects(
      verifyRelease({
        repository,
        eventName: "workflow_dispatch",
        sha,
        event: {},
        api: () => {
          throw Error("must not call API");
        },
        ...bad,
      }),
      /Unexpected|Untrusted|Invalid/,
    );
});

test("detector CLI writes full-validation evidence for pushes and docs-only evidence for PRs", () => {
  const dir = mkdtempSync(join(tmpdir(), "duraxis-classification-"));
  try {
    const git = (...args) => {
      const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    git("init");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    writeFileSync(join(dir, "README.md"), "# Before\n");
    git("add", ".");
    git("-c", "commit.gpgsign=false", "commit", "-m", "fixture");
    const before = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "README.md"), "# After\n");
    git("add", ".");
    git("-c", "commit.gpgsign=false", "commit", "-m", "docs");
    const eventFile = join(dir, "event.json"),
      output = join(dir, "output.txt");
    writeFileSync(eventFile, JSON.stringify({ before, pull_request: { base: { sha: before } } }));
    for (const eventName of ["push", "pull_request", "workflow_dispatch"]) {
      writeFileSync(output, "");
      const run = spawnSync(process.execPath, [resolve("scripts/ci/detect-changes.mjs")], {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: eventName,
          GITHUB_EVENT_PATH: eventFile,
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: "",
        },
      });
      assert.equal(run.status, 0, run.stderr);
      assert.match(readFileSync(output, "utf8"), /classification=documentation-only/);
      assert.ok(
        readFileSync(output, "utf8").includes(`functional=${eventName !== "pull_request"}`),
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("detector CLI writes categories for docs examples and functional source changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "duraxis-category-cli-"));
  try {
    const git = (...args) => {
      const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    git("init");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    writeFileSync(join(dir, "README.md"), "# Fixture\n");
    git("add", ".");
    git("-c", "commit.gpgsign=false", "commit", "-m", "fixture");
    let before = git("rev-parse", "HEAD");
    const eventFile = join(dir, "event.json");
    const output = join(dir, "output.txt");
    const summary = join(dir, "summary.txt");
    for (const scenario of [
      {
        path: "docs/examples/core.ts",
        expected: [
          "functional=false",
          "classification=documentation-only",
          "docs_examples=true",
          "physical_compatibility=false",
        ],
        category: "documentation-examples",
      },
      {
        path: "packages/core/src/repro.ts",
        expected: [
          "functional=true",
          "classification=comprehensive",
          "docs_examples=false",
          "physical_compatibility=true",
        ],
        category: "runtime",
      },
    ]) {
      const file = join(dir, scenario.path);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "// changed\n");
      git("add", scenario.path);
      git("-c", "commit.gpgsign=false", "commit", "-m", `change ${scenario.path}`);
      writeFileSync(eventFile, JSON.stringify({ pull_request: { base: { sha: before } } }));
      before = git("rev-parse", "HEAD");
      writeFileSync(output, "");
      writeFileSync(summary, "");
      const run = spawnSync(process.execPath, [resolve("scripts/ci/detect-changes.mjs")], {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: "pull_request",
          GITHUB_EVENT_PATH: eventFile,
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: summary,
        },
      });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(readFileSync(output, "utf8").trim().split("\n"), scenario.expected);
      assert.match(
        readFileSync(summary, "utf8"),
        new RegExp(`categories: ${scenario.category}\\.`),
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("policy keeps fork CI read-only and requires reviewable Changesets dispatch and secure publication", () => {
  const [workflows, setup] = loadPolicy();
  validatePolicy(workflows, setup);
  for (const mutate of [
    (w) => {
      delete w["ci.yml"].jobs.validate;
    },
    (w) => {
      w["ci.yml"].jobs["ci-gate"].name = "different-check";
    },
    (w) => {
      w["ci.yml"].jobs.validate.permissions = { contents: "write" };
    },
    (w) => {
      w["ci.yml"].jobs.validate.steps[0].with["persist-credentials"] = true;
    },
    (w) => {
      w["ci.yml"].jobs.validate.env = { TOKEN: "${{ secrets.AWS_SECRET_ACCESS_KEY }}" };
    },
    (w) => {
      w["ci.yml"].jobs.validate.steps.push({
        run: 'echo "${{ github.event.pull_request.title }}"',
      });
    },
    (w) => {
      w["ci.yml"].jobs.validate.permissions = { "id-token": "write" };
    },
    (w) => {
      w["extended.yml"].jobs.full.steps[1].with.cache = "true";
    },
    (w) => {
      w["publish.yml"].jobs.version.steps.pop();
    },
    (w) => {
      w["publish.yml"].jobs.publish.steps[0].with["persist-credentials"] = false;
    },
  ]) {
    const copy = structuredClone(workflows);
    mutate(copy);
    assert.throws(() => validatePolicy(copy, setup));
  }
});
