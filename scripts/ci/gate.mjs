import { appendFileSync } from "node:fs";
export const requiredJobs = [
  "changes",
  "validate",
  "docs-examples",
  "compatibility",
  "physical-compatibility",
  "quality-security",
];
export function evaluate(jobs, { eventName } = {}) {
  if (!jobs || typeof jobs !== "object") return false;
  const docs =
    eventName === "pull_request" &&
    jobs.changes?.result === "success" &&
    jobs.changes.outputs?.functional === "false" &&
    jobs.changes.outputs?.classification === "documentation-only";
  const examplesRequired = jobs.changes?.outputs?.docs_examples === "true";
  const examples =
    jobs["docs-examples"]?.result === "success" ||
    (jobs["docs-examples"]?.result === "skipped" &&
      (jobs.validate?.result === "success" || (docs && !examplesRequired)));
  const physicalRequired =
    eventName !== "pull_request" || jobs.changes?.outputs?.physical_compatibility === "true";
  const physical = physicalRequired
    ? jobs["physical-compatibility"]?.result === "success"
    : docs && jobs["physical-compatibility"]?.result === "skipped";
  return (
    examples &&
    physical &&
    jobs.changes?.result === "success" &&
    jobs["quality-security"]?.result === "success" &&
    (jobs.validate?.result === "success" || (docs && jobs.validate?.result === "skipped")) &&
    (jobs.compatibility?.result === "success" || (docs && jobs.compatibility?.result === "skipped"))
  );
}
if (process.argv[1]?.endsWith("gate.mjs")) {
  if (!process.env.RESULTS) throw Error("CI gate requires job results");
  const jobs = JSON.parse(process.env.RESULTS);
  const success = evaluate(jobs, { eventName: process.env.CI_EVENT_NAME });
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `CI gate: ${success ? "passed" : "failed"}\n${Object.entries(jobs)
        .map(([name, job]) => `${name}: ${job.result}`)
        .join(
          "\n",
        )}\nFunctional skips require a documentation-only PR classification; main pushes and dispatches require full validation.\n`,
    );
  if (!success) process.exitCode = 1;
}
