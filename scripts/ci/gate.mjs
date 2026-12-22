import { appendFileSync } from "node:fs";
export const requiredJobs = [
  "changes",
  "validate",
  "docs-examples",
  "compatibility",
  "physical-compatibility",
  "quality-security",
];
export function gateReport(jobs, { eventName } = {}) {
  const passed = evaluate(jobs, { eventName });
  if (!jobs || typeof jobs !== "object")
    return {
      passed: false,
      lines: [
        "Root failure: required job results were not provided.",
        "Downstream gate failure: CI cannot verify required jobs.",
      ],
    };

  const rootFailures = requiredJobs
    .filter((name) => ["failure", "cancelled"].includes(jobs[name]?.result))
    .map((name) => `${name} (${jobs[name].result})`);
  const docsOnly =
    eventName === "pull_request" &&
    jobs.changes?.result === "success" &&
    jobs.changes.outputs?.functional === "false" &&
    jobs.changes.outputs?.classification === "documentation-only";
  const examplesRequired = jobs.changes?.outputs?.docs_examples === "true";
  const lines = [];

  if (rootFailures.length) lines.push(`Root job failure(s): ${rootFailures.join(", ")}.`);
  if (jobs["docs-examples"]?.result === "skipped" && jobs.validate?.result === "success")
    lines.push(
      "Intentional skip: docs-examples was skipped because validate already ran validate:docs:examples.",
    );
  else if (jobs["docs-examples"]?.result === "skipped" && docsOnly && !examplesRequired)
    lines.push("Intentional skip: docs-examples was skipped because no complete example changed.");

  if (passed)
    lines.push("CI gate passed: all required jobs passed or met an explicit skip condition.");
  else {
    if (!rootFailures.length) {
      const unmet = requiredJobs
        .filter((name) => !["success", "skipped"].includes(jobs[name]?.result))
        .map((name) => `${name} (${jobs[name]?.result ?? "missing"})`);
      if (unmet.length) lines.push(`Unmet required job result(s): ${unmet.join(", ")}.`);
    }
    lines.push(
      "Downstream gate failure: one or more required jobs failed, were cancelled, or did not satisfy an allowed skip condition.",
    );
  }
  lines.push(
    `Job results: ${Object.entries(jobs)
      .map(([name, job]) => `${name}=${job.result}`)
      .join(", ")}.`,
  );
  return { passed, lines };
}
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
  const report = gateReport(jobs, { eventName: process.env.CI_EVENT_NAME });
  console.log(report.lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `${report.lines.join("\n")}\nFunctional skips require a documentation-only PR classification; main pushes and dispatches require full validation.\n`,
    );
  if (!report.passed) process.exitCode = 1;
}
