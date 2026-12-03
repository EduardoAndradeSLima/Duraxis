import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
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
    for (const job of jobs)
      for (const step of job.steps ?? []) {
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
  assert.ok(
    setup.runs.steps.some((s) => s.run?.includes("pnpm install --frozen-lockfile")),
    "Frozen install required",
  );
  const release = workflows["publish.yml"];
  assert.deepEqual(Object.keys(release.on).sort(), ["workflow_dispatch", "workflow_run"]);
  assert.deepEqual(release.on.workflow_run.workflows, ["CI"]);
  assert.deepEqual(release.on.workflow_run.branches, ["main"]);
  assert.equal(release.permissions.contents, "read");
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
  assert.equal(ci.jobs["ci-gate"].if, "always()");
  assert.deepEqual(ci.jobs["ci-gate"].needs, [
    "changes",
    "validate",
    "compatibility",
    "quality-security",
  ]);
  assert.ok(workflows["extended.yml"].on.workflow_call, "Awaitable prepublication checks required");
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
