import { readFileSync, appendFileSync } from "node:fs";
export function trustedRun(run, repository, sha) {
  return (
    run?.event === "push" &&
    run.head_branch === "main" &&
    run.head_repository?.full_name === repository &&
    run.conclusion === "success" &&
    run.head_sha === sha
  );
}
export function validGate(jobs) {
  const expected = ["changes", "validate", "compatibility", "quality-security", "ci-gate"];
  return expected.every((name) =>
    jobs.some((job) => job.name === name && job.conclusion === "success"),
  );
}
const api = async (path) => {
  const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
    },
  });
  if (!r.ok) throw Error(`GitHub eligibility request failed (${r.status})`);
  return r.json();
};
if (process.env.GITHUB_ACTIONS === "true" && process.argv[1]?.endsWith("release-eligibility.mjs")) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  if (process.env.GITHUB_REPOSITORY !== "Joaopdiasventura/Duraxis")
    throw Error("Unexpected release repository");
  if (!["workflow_run", "workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME))
    throw Error("Untrusted release trigger");
  const sha = process.env.RELEASE_SHA || event.workflow_run?.head_sha || process.env.GITHUB_SHA;
  const head = await api("git/ref/heads/main");
  if (head.object.sha !== sha) throw Error("Release commit is stale or not main");
  const runs = await api(`actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=100`);
  const run = runs.workflow_runs.find((r) => trustedRun(r, process.env.GITHUB_REPOSITORY, sha));
  if (!run || (event.workflow_run && event.workflow_run.id !== run.id))
    throw Error("Successful trusted main CI required");
  const jobs = await api(`actions/runs/${run.id}/jobs?per_page=100`);
  if (!validGate(jobs.jobs)) throw Error("Complete successful CI gate required");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha=${sha}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `Release eligible: trusted push CI ${run.id}, exact current main SHA ${sha}.\n`,
    );
}
