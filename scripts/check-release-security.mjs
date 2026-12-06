import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { requiredJobs } from "./ci/gate.mjs";
import { createRequire } from "node:module";
// Reuse the YAML parser installed by the locked Vite toolchain.
const { parse } = createRequire(import.meta.resolve("vite"))("yaml");
export function validatePolicy(workflows, setup) {
  for (const [name, workflow] of Object.entries({ ...workflows, setup })) {
    assert.ok(workflow && typeof workflow === "object", `${name}: invalid YAML`);
    assert.doesNotMatch(
      JSON.stringify(workflow),
      /"(?:NODE_AUTH_TOKEN|NPM_TOKEN|NPM_AUTH_TOKEN)"\s*:|_authToken\s*=|secrets\.(?:NODE_AUTH_TOKEN|NPM_TOKEN|NPM_AUTH_TOKEN)/,
      `${name}: token authentication forbidden`,
    );
    assert.ok(!workflow.on?.pull_request_target, `${name}: privileged PR trigger`);
    const jobs = workflow.jobs ? Object.values(workflow.jobs) : [{ steps: workflow.runs?.steps }];
    for (const job of jobs) {
      assert.ok(!job["continue-on-error"], `${name}: hidden job failure`);
      for (const step of job.steps ?? []) {
        assert.doesNotMatch(
          step.run ?? "",
          /\$\{\{[^}]*?(?:github\.(?:event|head_ref|ref_name)|inputs\.)/,
          `${name}: contributor input interpolated into shell`,
        );
        if (step.uses && !step.uses.startsWith("./"))
          assert.match(step.uses, /@[a-f0-9]{40}$/, `${name}: unpinned action`);
        assert.ok(!step["continue-on-error"], `${name}: hidden failure`);
        for (const key of Object.keys(step.env ?? {}))
          assert.ok(
            !/^(NODE_AUTH_TOKEN|NPM_TOKEN|NPM_AUTH_TOKEN)$/.test(key),
            `${name}: npm token forbidden`,
          );
      }
    }
  }
  assert.ok(
    setup.runs.steps.some((s) => s.run?.includes("pnpm install --frozen-lockfile")),
    "Frozen install required",
  );
  const release = workflows["publish.yml"];
  assert.deepEqual(Object.keys(release.on).sort(), ["workflow_dispatch", "workflow_run"]);
  assert.deepEqual(release.on.workflow_run.workflows, ["CI"]);
  assert.deepEqual(release.on.workflow_run.branches, ["main"]);
  assert.equal(release.permissions.contents, "read");
  assert.deepEqual(release.jobs.mode.permissions, { contents: "read", actions: "read" });
  assert.deepEqual(release.jobs.version.permissions, {
    contents: "write",
    "pull-requests": "write",
    actions: "write",
  });
  assert.match(release.jobs.mode.if, /workflow_dispatch' && github.ref == 'refs\/heads\/main'/);
  assert.equal(release.concurrency.group, "duraxis-release-main");
  assert.equal(release.concurrency["cancel-in-progress"], false);
  assert.match(release.jobs.mode.if, /workflow_run.conclusion == 'success'/);
  assert.match(release.jobs.mode.if, /workflow_run.event == 'push'/);
  assert.match(release.jobs.mode.if, /head_repository.full_name == github.repository/);
  assert.deepEqual(release.jobs.publish.needs, ["mode", "extended"]);
  assert.match(release.jobs.publish.if, /needs.extended.result == 'success'/);
  assert.equal(release.jobs.extended.uses, "./.github/workflows/extended.yml");
  assert.equal(release.jobs.publish.environment, "npm");
  assert.deepEqual(release.jobs.publish.permissions, {
    contents: "write",
    actions: "read",
    "id-token": "write",
  });
  for (const name of ["mode", "version", "publish"]) {
    const steps = release.jobs[name].steps;
    assert.ok(
      steps.some((s) => s.run === "node scripts/ci/release-eligibility.mjs"),
      `${name}: eligibility guard required`,
    );
    const checkout = steps.find((s) => s.uses?.startsWith("actions/checkout@"));
    assert.equal(
      checkout.with.ref,
      name === "mode"
        ? "${{ github.event.workflow_run.head_sha || github.sha }}"
        : "${{ needs.mode.outputs.sha }}",
    );
    assert.equal(
      steps.find((s) => s.uses === "./.github/actions/setup-workspace").with.cache,
      "false",
    );
  }
  for (const name of ["version", "publish"]) {
    const steps = release.jobs[name].steps;
    const guard = steps.findIndex((s) => s.run === "node scripts/ci/release-eligibility.mjs");
    const action = steps.findIndex((s) => s.uses?.startsWith(`changesets/action/${name}@`));
    assert.ok(guard >= 0 && action > guard, `${name}: guard must precede privileged action`);
  }
  assert.equal(
    release.jobs.publish.steps.find((s) => s.uses?.startsWith("changesets/action/publish@")).with
      .script,
    "pnpm release",
  );
  const ci = workflows["ci.yml"];
  assert.deepEqual(
    Object.keys(ci.jobs).sort(),
    [...requiredJobs, "ci-gate"].sort(),
    "Required CI jobs changed",
  );
  assert.deepEqual(Object.keys(ci.on).sort(), ["pull_request", "push", "workflow_dispatch"]);
  assert.deepEqual(ci.permissions, { contents: "read" });
  for (const [name, job] of Object.entries(ci.jobs)) {
    assert.ok(!job.permissions, `${name}: common CI cannot elevate permissions`);
    assert.ok(!job.environment && !job.secrets, `${name}: PR CI cannot access protected resources`);
    assert.ok(!job.name || job.name === name, `${name}: stable check name changed`);
  }
  assert.doesNotMatch(
    JSON.stringify(ci),
    /\$\{\{\s*secrets[.\[]/,
    "PR CI must not receive secrets",
  );
  assert.equal(
    ci.jobs.changes.outputs.classification,
    "${{ steps.detect.outputs.classification }}",
  );
  for (const name of ["validate", "compatibility"])
    assert.equal(ci.jobs[name].if, "needs.changes.outputs.functional == 'true'");
  const gate = ci.jobs["ci-gate"].steps.find((s) => s.run === "node scripts/ci/gate.mjs");
  assert.equal(gate.env.RESULTS, "${{ toJSON(needs) }}");
  assert.equal(gate.env.CI_EVENT_NAME, "${{ github.event_name }}");
  for (const [workflowName, workflow] of Object.entries(workflows)) {
    if (workflowName !== "publish.yml")
      assert.deepEqual(workflow.permissions, { contents: "read" });
    for (const [jobName, job] of Object.entries(workflow.jobs)) {
      if (workflowName !== "publish.yml" && job.permissions)
        assert.deepEqual(
          job.permissions,
          { contents: "read" },
          `${workflowName}/${jobName}: read-only validation required`,
        );
      assert.ok(
        Number.isInteger(job["timeout-minutes"]) || job.uses,
        `${workflowName}/${jobName}: timeout required`,
      );
      if (!(workflowName === "publish.yml" && jobName === "publish"))
        assert.ok(!job.permissions?.["id-token"], `${workflowName}/${jobName}: OIDC forbidden`);
      for (const step of job.steps ?? []) {
        if (!step.uses?.startsWith("actions/checkout@")) continue;
        if (workflowName === "publish.yml" && ["version", "publish"].includes(jobName))
          assert.notEqual(
            step.with?.["persist-credentials"],
            false,
            `${jobName}: authenticated Git required`,
          );
        else
          assert.equal(
            step.with?.["persist-credentials"],
            false,
            `${workflowName}/${jobName}: persisted credentials forbidden`,
          );
      }
    }
  }
  assert.doesNotMatch(
    JSON.stringify(release),
    /actions\/download-artifact@/,
    "Release cannot consume PR artifacts",
  );
  const extended = workflows["extended.yml"];
  assert.equal(
    extended.jobs.full.steps.find((s) => s.uses === "./.github/actions/setup-workspace").with.cache,
    "${{ inputs.sha && 'false' || 'true' }}",
  );
  assert.equal(
    extended.jobs["external-s3"].if,
    "github.event_name == 'workflow_dispatch' && inputs.live-s3 && github.ref == 'refs/heads/main'",
  );
  assert.equal(extended.jobs["external-s3"].environment, "s3-integration");

  assert.equal(ci.jobs["ci-gate"].if, "always()");
  assert.deepEqual(ci.jobs["ci-gate"].needs, [
    "changes",
    "validate",
    "compatibility",
    "quality-security",
  ]);
  assert.ok(workflows["extended.yml"].on.workflow_call, "Awaitable prepublication checks required");
  assert.ok(
    release.jobs.mode.steps.some((s) => s.uses?.startsWith("changesets/action/select-mode@")),
    "Changesets mode selection required",
  );
  assert.ok(
    release.jobs.version.steps.some(
      (s) => s.run === "gh workflow run ci.yml --ref changeset-release/main",
    ),
    "Changesets branch CI dispatch required",
  );
}
export function loadPolicy(root = new URL("../.github/", import.meta.url)) {
  const workflows = Object.fromEntries(
    readdirSync(new URL("workflows/", root))
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => [f, parse(readFileSync(new URL(`workflows/${f}`, root), "utf8"))]),
  );
  return [
    workflows,
    parse(readFileSync(new URL("actions/setup-workspace/action.yml", root), "utf8")),
  ];
}
if (process.argv[1]?.endsWith("check-release-security.mjs")) {
  validatePolicy(...loadPolicy());
  console.log(
    "Structural workflow policy passed. Remote environment, branch protections and npm Trusted Publisher settings require administrator verification.",
  );
}
