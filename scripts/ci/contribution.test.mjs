import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { validationPlan } from "./detect-changes.mjs";
import { evaluate, requiredJobs } from "./gate.mjs";
import { trustedRun, validGate, verifyRelease } from "./release-eligibility.mjs";
import { loadPolicy, validatePolicy } from "../check-release-security.mjs";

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
const results = () => Object.fromEntries(requiredJobs.map((name) => [name, { result: "success" }]));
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

test("only recognized documentation PRs skip functionality; main and release-branch dispatches are comprehensive", () => {
  const docs = [
    "README.md",
    "CONTRIBUTING.md",
    "docs/guide.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
  ];
  assert.deepEqual(validationPlan(docs, "pull_request"), {
    classification: "documentation-only",
    functional: false,
  });
  for (const event of ["push", "workflow_dispatch", undefined, "unknown"])
    assert.equal(validationPlan(docs, event).functional, true);
  for (const path of [
    "packages/core/src/index.ts",
    ".github/workflows/ci.yml",
    ".github/dependabot.yml",
    ".github/CODEOWNERS",
    "scripts/check-release-security.mjs",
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
    });
  assert.equal(validationPlan([], "pull_request").functional, true);
});

test("CI gate rejects missing/cancelled jobs and unproved skips for every mandatory job", () => {
  const docs = results();
  docs.changes.outputs = { functional: "false", classification: "documentation-only" };
  docs.validate.result = docs.compatibility.result = "skipped";
  assert.equal(evaluate(docs, { eventName: "pull_request" }), true);
  for (const eventName of ["push", "workflow_dispatch", undefined])
    assert.equal(evaluate(docs, { eventName }), false);
  for (const outputs of [
    {},
    { functional: "false" },
    { classification: "documentation-only" },
    { functional: "false", classification: "unknown" },
    { functional: "true", classification: "documentation-only" },
  ])
    assert.equal(
      evaluate({ ...docs, changes: { result: "success", outputs } }, { eventName: "pull_request" }),
      false,
    );
  for (const name of requiredJobs) {
    const absent = results();
    delete absent[name];
    assert.equal(evaluate(absent), false);
    for (const result of ["failure", "cancelled", "skipped", undefined]) {
      const jobs = results();
      jobs[name].result = result;
      assert.equal(evaluate(jobs), false);
    }
  }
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
