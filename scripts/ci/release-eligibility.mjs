import { evaluate, requiredJobs } from "./gate.mjs";
import { readFileSync, appendFileSync } from "node:fs";
export function trustedRun(run, repository, sha) {
  return (
    run?.event === "push" &&
    run.status === "completed" &&
    run.head_branch === "main" &&
    run.head_repository?.full_name === repository &&
    run.conclusion === "success" &&
    run.head_sha === sha
  );
}
export function validGate(jobs) {
  if (!Array.isArray(jobs)) return false;
  const expected = [...requiredJobs, "ci-gate"];
  if (!expected.every((name) => jobs.filter((job) => job.name === name).length === 1)) return false;
  if (!expected.every((name) => jobs.find((job) => job.name === name).status === "completed"))
    return false;
  const results = Object.fromEntries(jobs.map((job) => [job.name, { result: job.conclusion }]));
  return results["ci-gate"].result === "success" && evaluate(results, { eventName: "push" });
}
export async function verifyRelease({ repository, eventName, sha, event, api }) {
  if (repository !== "Joaopdiasventura/Duraxis") throw Error("Unexpected release repository");
  if (!["workflow_run", "workflow_dispatch"].includes(eventName))
    throw Error("Untrusted release trigger");
  if (!/^[a-f0-9]{40}$/.test(sha ?? "")) throw Error("Invalid release SHA");
  if (eventName === "workflow_run" && !trustedRun(event?.workflow_run, repository, sha))
    throw Error("Untrusted triggering CI");
  const head = await api("git/ref/heads/main");
  if (head.object.sha !== sha) throw Error("Release commit is stale or not main");
  const runs = await api(`actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=100`);
  const run =
    eventName === "workflow_run"
      ? runs.workflow_runs.find(
          (r) => r.id === event.workflow_run.id && trustedRun(r, repository, sha),
        )
      : runs.workflow_runs.find((r) => trustedRun(r, repository, sha));
  if (!run) throw Error("Successful trusted main CI required");
  const jobs = await api(`actions/runs/${run.id}/jobs?per_page=100`);
  // This workflow has five jobs. Incomplete/truncated API evidence must fail closed.
  if (jobs.total_count !== jobs.jobs?.length || !validGate(jobs.jobs))
    throw Error("Complete successful CI gate required");
  if ((await api("git/ref/heads/main")).object.sha !== sha)
    throw Error("Release commit advanced during eligibility verification");
  return { sha, runId: run.id };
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
  const sha = process.env.RELEASE_SHA || event.workflow_run?.head_sha || process.env.GITHUB_SHA;
  const { runId } = await verifyRelease({
    repository: process.env.GITHUB_REPOSITORY,
    eventName: process.env.GITHUB_EVENT_NAME,
    sha,
    event,
    api,
  });
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha=${sha}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `Release eligible: trusted push CI ${runId}, exact current main SHA ${sha}.\n`,
    );
}
